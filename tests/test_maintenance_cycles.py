"""Review cycles against isolated factory data, using the same mutation API as the UI."""
import base64
import datetime as dt
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch
from zoneinfo import ZoneInfo

from harvest import core, external_maintenance, maintenance, repairs, service_history, service_photos


class MaintenanceCycles(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(tempfile.TemporaryDirectory())
        self.path = Path(folder) / "cycles.sqlite"
        core.initialize(self.path)
        self.db = self.enterContext(closing(core.connect(self.path)))
        for name, role, work, inspect in (
            ("manager", "manager", 0, 0),
            ("worker", "employee", 1, 1),
            ("coworker", "employee", 1, 0),
            ("inspector", "employee", 0, 1),
        ):
            self.db.execute(
                """INSERT INTO users(username,name,role,password,rate,
                    repair_work_access,repair_verify_access) VALUES(?,?,?,'unused',0,?,?)""",
                (name, name, role, work, inspect),
            )
        self.db.commit()
        self.today = dt.date(2026, 11, 26)  # Thursday before a month boundary.
        self.enterContext(patch.object(core, "business_today", side_effect=lambda: self.today))

    def user(self, name):
        return self.db.execute("SELECT * FROM users WHERE username=?", (name,)).fetchone()

    def act(self, who, action, **data):
        with self.db:
            return core.mutate(self.db, self.user(who), action, data)

    def listed(self, module, who="manager"):
        with self.db:
            return module.listing(self.db, self.user(who))

    def pending(self, module, who):
        user = self.user(who)
        with self.db:
            return module.pending_count(self.db, user, repairs.permissions(self.db, user))

    def plan(self, due, unit="months", interval=1):
        equipment = self.act("manager", "pm_equipment", name="Compressor", category="Air")["id"]
        plan = self.act("manager", "pm_plan", equipment_id=equipment, next_due=due,
                        content="Inspect filters", unit=unit, interval=interval)["id"]
        return equipment, plan

    def test_each_workflow_retains_two_rejections_and_a_final_pass(self):
        for equipment in ("Sink","Boiler"):
            self.act("manager","pm_equipment",name=equipment,category="设备")
        repair_id = self.act("manager", "repair_create", equipment="Sink", location="Room 1",
                             issue="Leak")["id"]
        self.plan(self.today.isoformat())
        task_id = self.listed(maintenance)["tasks"][0]["id"]
        service_id = self.act("manager", "external_create", equipment="Boiler",
                              remind_on=self.today.isoformat())["id"]
        self.act("worker", "external_book", id=service_id, appointment="2026-11-26T09:30")
        cases = (
            (repairs, "orders", repair_id, "repair_submit", "repair_reject", "repair_verify",
             {"work": "Seal joint", "cause": "Worn seal", "prevention": "Inspect seal"}, {}),
            (maintenance, "tasks", task_id, "pm_complete", "pm_reject", "pm_verify",
             {"note": "Cleaned filter"}, {"frequency": "ok"}),
            (external_maintenance, "orders", service_id, "external_visit", "external_reject",
             "external_verify", {}, {"report_received": "yes"}),
        )
        for module, key, oid, submit, reject, verify, fields, approval in cases:
            with self.subTest(action=submit):
                for reason in ("Still leaking", "Seal needs adjustment"):
                    self.act("worker", submit, id=oid, **fields)
                    for actor, invalid in (("worker", reason), ("coworker", reason), ("inspector", " ")):
                        with self.assertRaises(core.RuleError):
                            self.act(actor, reject, id=oid, reason=invalid)
                    self.act("inspector", reject, id=oid, reason=reason)
                    self.assertEqual(self.pending(module, "worker"), 1)
                    self.assertEqual(self.pending(module, "coworker"), 0)
                    with self.assertRaises(core.RuleError):
                        self.act("coworker", submit, id=oid, **fields)
                    with self.assertRaises(core.RuleError):
                        self.act("inspector", verify, id=oid, **approval)
                self.act("worker", submit, id=oid, **fields)
                with self.assertRaises(core.RuleError):
                    self.act("manager", verify, id=oid, **approval)
                self.act("inspector", verify, id=oid, **approval)
                order = self.listed(module)[key][0]
                self.assertEqual(order["status"], "closed")
                history = order["history"]
                self.assertEqual([h["kind"] for h in history], ["submit", "reject"] * 2 + ["submit", "pass"])
                self.assertEqual([h["actor_name"] for h in history], ["worker", "inspector"] * 3)
                self.assertEqual([h["note"] for h in history if h["kind"] == "reject"],
                                 ["Still leaking", "Seal needs adjustment"])
                with self.assertRaises(core.RuleError):
                    self.act("inspector", verify, id=oid, **approval)

    def test_calendar_week_opens_on_monday_requires_reason_after_sunday(self):
        self.plan("2026-12-02")
        thursday = self.listed(maintenance)
        self.assertEqual(thursday["tasks"], [])
        self.assertEqual(thursday["upcoming"], [])
        self.today = dt.date(2026, 11, 27)
        friday = self.listed(maintenance)
        self.assertEqual(friday["tasks"], [])
        self.assertEqual([t["due"] for t in friday["upcoming"]], ["2026-12-02"])
        self.today = dt.date(2026, 11, 30)
        task = self.listed(maintenance)["tasks"][0]
        self.assertEqual(task["due"], "2026-12-02")
        self.today = dt.date(2026, 12, 6)
        self.act("worker", "pm_complete", id=task["id"])
        self.act("inspector", "pm_verify", id=task["id"], frequency="ok")
        self.plan("2026-12-06")
        other = next(t for t in self.listed(maintenance)["tasks"] if t["status"] == "open")
        self.today = dt.date(2026, 12, 7)
        for reason in (None, "   "):
            with self.assertRaises(core.RuleError):
                self.act("worker", "pm_complete", id=other["id"], delay_reason=reason)
        self.act("worker", "pm_complete", id=other["id"], delay_reason="Waiting for filter")
        record = next(t for t in self.listed(maintenance)["tasks"] if t["id"] == other["id"])
        self.assertEqual(record["history"][0]["delay_reason"], "Waiting for filter")

    def test_reactivation_recovers_same_asset_without_backfilling_paused_months(self):
        equipment, plan = self.plan("2026-11-26")
        original = self.listed(maintenance)["tasks"][0]
        self.act("manager", "pm_retire", id=equipment)
        self.today = dt.date(2027, 4, 1)
        with self.assertRaises(core.RuleError):
            self.act("worker", "pm_restore", id=equipment)
        self.act("manager", "pm_restore", id=equipment)
        records = self.listed(maintenance)
        self.assertEqual([(e["id"], e["retired"]) for e in records["equipment"]], [(equipment, 0)])
        self.assertEqual([p["id"] for p in records["plans"]], [plan])
        self.assertEqual([t["id"] for t in records["tasks"]], [original["id"]])
        self.assertEqual(records["plans"][0]["next_due"], "2027-04-26")

    def test_evidence_is_tied_to_each_decision_and_rates_count_inspections(self):
        self.act("manager","pm_equipment",name="Sink",category="设备")
        oid = self.act("manager", "repair_create", equipment="Sink", location="Packing",
                       issue="Joint leak")["id"]
        work = dict(id=oid, work="Replace seal", cause="Wear", prevention="Inspect monthly")
        with self.assertRaises(core.RuleError):
            self.act("worker", "repair_submit", photo="not an image", **work)
        self.assertEqual(self.listed(repairs)["orders"][0]["status"], "open")
        png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWO8AAAAASUVORK5CYII="
        self.act("worker", "repair_submit", photo=png, **work)
        first_revision = self.listed(repairs)["orders"][0]["history"][-1]["id"]
        self.act("inspector", "repair_reject", id=oid, revision=first_revision, reason="Leak", photo=png)
        self.act("worker", "repair_submit", **work)
        with self.assertRaises(core.RuleError):
            self.act("inspector", "repair_verify", id=oid, revision=first_revision)
        self.act("inspector", "repair_verify", id=oid)
        record = self.listed(repairs)["orders"][0]
        evidence = [h["photo_id"] for h in record["history"]]
        self.assertEqual(evidence[:2], [h["id"] for h in record["history"][:2]])
        self.assertEqual(evidence[2:], [None, None])
        for photo_id in evidence[:2]:
            self.assertEqual(service_history.photo(self.db, self.user("inspector"), photo_id),
                             (base64.b64decode(png), "image/png"))
        self.db.execute("UPDATE users SET repair_work_access=0,repair_create_access=1 WHERE username='coworker'")
        with self.assertRaises(core.RuleError):
            service_history.photo(self.db, self.user("coworker"), evidence[0])
        year = dt.datetime.fromisoformat(record["history"][-1]["at"]).astimezone(ZoneInfo("America/Toronto")).year
        with self.assertRaises(core.RuleError):
            service_history.rates(self.db, self.user("worker"), year)
        rates = service_history.rates(self.db, self.user("manager"), year)
        self.assertEqual([(r["name"], r["total"], r["rejected"]) for r in rates], [("worker", 2, 1)])

    def test_storage_failure_rolls_back_work_and_retries_without_duplicate_events(self):
        self.act("manager", "pm_equipment", name="Sink", category="设备")
        oid = self.act("manager", "repair_create", equipment="Sink", location="Room", issue="Leak")["id"]
        work = dict(id=oid, work="Fixed", cause="Wear", prevention="Inspect")
        raw = b"\xff\xd8\xff test \xff\xd9"
        image = base64.b64encode(raw).decode("ascii")
        with patch.object(service_photos.Store, "write", side_effect=core.RuleError("offline")):
            with self.assertRaisesRegex(core.RuleError, "offline"):
                self.act("worker", "repair_submit", photo=image, **work)
        order = self.listed(repairs)["orders"][0]
        self.assertEqual((order["status"], order["history"]), ("open", []))
        self.act("worker", "repair_submit", photo=image, **work)
        self.act("inspector", "repair_reject", reason="Seal", id=oid, photo=image)
        self.assertEqual(self.db.execute("SELECT count(*) FROM service_photo_links").fetchone()[0], 2)
        self.assertEqual(self.db.execute("SELECT count(*) FROM service_photo_objects").fetchone()[0], 1)
        self.assertEqual(self.db.execute("SELECT count(*) FROM service_photos").fetchone()[0], 0)

    def test_legacy_evidence_and_new_files_can_coexist_on_the_same_order(self):
        self.act("manager", "pm_equipment", name="Sink", category="设备")
        oid = self.act("manager", "repair_create", equipment="Sink", location="Room", issue="Leak")["id"]
        self.act("worker", "repair_submit", id=oid, work="Seal", cause="Wear", prevention="Inspect")
        first = self.listed(repairs)["orders"][0]["history"][0]["id"]
        raw = b"\xff\xd8\xff legacy \xff\xd9"
        with self.db:
            self.db.execute("INSERT INTO service_photos VALUES(?,?,?)", (first, "image/jpeg", raw))
        new = b"\xff\xd8\xff returned \xff\xd9"
        self.act("inspector", "repair_reject", id=oid, reason="Leak",
                 photo=base64.b64encode(new).decode("ascii"))
        events = self.listed(repairs)["orders"][0]["history"]
        self.assertEqual([e["photo_id"] for e in events], [e["id"] for e in events])
        for event, expected in zip(events, (raw, new)):
            self.assertEqual(service_history.photo(self.db, self.user("inspector"), event["id"]),
                             (expected, "image/jpeg"))

    def test_forecast_month_end_preserves_schedule_and_omits_retired_plans(self):
        equipment, _ = self.plan("2026-12-31")
        start, end = dt.date(2027, 2, 1), dt.date(2027, 3, 31)
        snapshot = self.listed(maintenance)
        self.assertEqual([t["due"] for t in maintenance.forecast(self.db, start, end)],
                         ["2027-02-28", "2027-03-31"])
        self.assertEqual(self.listed(maintenance), snapshot)
        self.act("manager", "pm_retire", id=equipment)
        self.assertEqual(maintenance.forecast(self.db, start, end), [])
