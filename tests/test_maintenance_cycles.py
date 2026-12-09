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

    def test_manager_handoff_routes_rework_and_review_across_all_flows(self):
        equipment = self.act("manager", "pm_equipment", name="Boiler", category="Heating")["id"]
        repair = self.act("manager", "repair_create", equipment_id=equipment, location="Plant", issue="Leak")["id"]
        self.plan(self.today.isoformat())
        pm = self.listed(maintenance)["tasks"][0]["id"]
        external = self.act("manager", "external_create", equipment_id=equipment,
                            remind_on=self.today.isoformat())["id"]
        self.act("worker", "external_book", id=external, appointment="2026-11-26T10:00")
        cases = [
            ("repair", repairs, "orders", repair, "repair_submit",
             {"work":"Seal joint", "cause":"Wear", "prevention":"Inspect"}, {}),
            ("pm", maintenance, "tasks", pm, "pm_complete", {"note":"Inspect seal"}, {"frequency":"ok"}),
            ("external", external_maintenance, "orders", external, "external_visit", {}, {"report_received":"yes"}),
        ]
        worker, coworker, manager = [self.user(n)["id"] for n in ("worker", "coworker", "manager")]
        for flow, module, key, oid, submit, work, approval in cases:
            with self.subTest(flow=flow):
                def options():
                    return service_history.transfer_options(self.db, self.user("manager"), flow, oid)
                def handoff(who, recipient, revision, reason="Cover leave"):
                    return self.act(who, "service_transfer", flow=flow, id=oid, to_id=recipient,
                                    revision=revision, reason=reason)
                self.act("worker", submit, id=oid, **work)
                self.act("inspector", flow+"_reject", id=oid, reason="Redo seal",
                         **({"rework_due":"2026-12-03"} if flow == "pm" else {}))
                stage = options()
                self.assertEqual((stage["role"], stage["from_name"]), ("work", "worker"))
                candidates = {row["id"] for row in stage["candidates"]}
                self.assertIn(coworker, candidates)
                self.assertNotIn(worker, candidates)
                self.assertNotIn(self.user("inspector")["id"], candidates)
                for who, recipient, reason in (("worker", coworker, "Leave"), ("manager", worker, "Leave"),
                                               ("manager", coworker, "  ")):
                    with self.assertRaises(core.RuleError):
                        handoff(who, recipient, stage["revision"], reason)
                with self.assertRaises(core.RuleError):
                    self.act("coworker", submit, id=oid, **work)
                handoff("manager", coworker, stage["revision"])
                with self.assertRaises(core.RuleError):
                    handoff("manager", manager, stage["revision"])
                self.assertEqual(self.pending(module, "worker"), 0)
                self.assertEqual(self.pending(module, "coworker"), 1)
                if flow == "pm":
                    self.assertEqual(self.listed(module)[key][0]["submission_deadline"], "2026-12-03")
                with self.assertRaises(core.RuleError):
                    self.act("worker", submit, id=oid, **work)
                self.act("coworker", submit, id=oid, **work)
                stage = options()
                self.assertEqual((stage["role"], stage["from_name"]), ("review", "inspector"))
                self.assertFalse({worker, coworker} & {r["id"] for r in stage["candidates"]})
                with self.assertRaises(core.RuleError):
                    handoff("manager", worker, stage["revision"])
                handoff("manager", manager, stage["revision"], "Inspector on leave")
                self.assertEqual(self.pending(module, "inspector"), 0)
                self.assertEqual(self.pending(module, "manager"), 1)
                for who in ("worker", "coworker", "inspector"):
                    with self.assertRaises(core.RuleError):
                        self.act(who, flow+"_verify", id=oid, **approval)
                self.act("manager", flow+"_verify", id=oid, **approval)
                history = self.listed(module)[key][0]["history"]
                self.assertEqual([h["kind"] for h in history],
                                 ["submit", "reject", "transfer", "submit", "transfer", "pass"])
                changes = [h for h in history if h["kind"] == "transfer"]
                self.assertEqual([(h["transfer_role"], h["from_name"], h["to_name"], h["actor_name"], h["note"])
                                  for h in changes], [("work","worker","coworker","manager","Cover leave"),
                                                      ("review","inspector","manager","manager","Inspector on leave")])
                for event in changes:
                    self.assertIsNotNone(dt.datetime.fromisoformat(event["at"]).tzinfo)
                self.assertEqual([h["worker"] for h in history if h["kind"] in ("reject", "pass")],
                                 [worker, coworker])
                with self.assertRaises(core.RuleError):
                    handoff("manager", worker, history[-1]["id"])
                year = dt.datetime.fromisoformat(history[-1]["at"]).astimezone(ZoneInfo("America/Toronto")).year
                rates = [r for r in service_history.rates(self.db, self.user("manager"), year) if r["flow"] == flow]
                self.assertEqual({r["id"]: (r["total"], r["rejected"], r["completed"]) for r in rates},
                                 {worker: (1, 1, 0), coworker: (1, 0, 1)})

    def test_handoff_rechecks_eligibility_and_preserves_historical_names(self):
        self.plan(self.today.isoformat())
        oid = self.listed(maintenance)["tasks"][0]["id"]
        self.act("worker", "pm_complete", id=oid)
        self.act("inspector", "pm_reject", id=oid, reason="Redo seal")
        opts = service_history.transfer_options(self.db, self.user("manager"), "pm", oid)
        data = dict(flow="pm", id=oid, to_id=self.user("coworker")["id"], reason="On leave", revision=opts["revision"])
        with self.assertRaises(core.RuleError):
            service_history.transfer_options(self.db, self.user("worker"), "pm", oid)
        for flag, value in (("deleted", 1), ("repair_work_access", 0)):
            with self.db:
                self.db.execute(f"UPDATE users SET {flag}=? WHERE username='coworker'", (value,))
            with self.assertRaises(core.RuleError):
                self.act("manager", "service_transfer", **data)
            self.assertEqual(self.pending(maintenance, "worker"), 1)
            with self.db:
                self.db.execute(f"UPDATE users SET {flag}=? WHERE username='coworker'", (1-value,))
        self.act("manager", "service_transfer", **data)
        self.db.execute("UPDATE users SET name='New name' WHERE username='coworker'")
        self.assertEqual(self.listed(maintenance)["tasks"][0]["history"][-1]["to_name"], "coworker")

    def test_stalled_review_with_no_independent_replacement(self):
        self.plan(self.today.isoformat())
        oid = self.listed(maintenance)["tasks"][0]["id"]
        self.act("manager", "pm_complete", id=oid)
        self.act("inspector", "pm_reject", id=oid, reason="Recheck")
        self.act("manager", "pm_complete", id=oid, note="Rechecked")
        self.db.execute("UPDATE users SET repair_verify_access=0 WHERE username='worker'")
        opts = service_history.transfer_options(self.db, self.user("manager"), "pm", oid)
        self.assertEqual((opts["role"], opts["candidates"]), ("review", []))
        with self.assertRaises(core.RuleError):
            self.act("manager", "service_transfer", flow="pm", id=oid, to_id=self.user("manager")["id"],
                     reason="No other verifier available", revision=opts["revision"])
        self.assertEqual(self.pending(maintenance, "inspector"), 1)
        self.act("inspector", "pm_verify", id=oid, frequency="ok")

    def test_first_pass_and_per_inspection_use_different_denominators(self):
        equipment = self.act("manager", "pm_equipment", name="Pump", category="Air")["id"]
        for index in range(10):
            oid = self.act("manager", "repair_create", equipment_id=equipment, location="Shop",
                           issue="Leak")["id"]
            work = dict(id=oid, work="Seal joint", cause="Wear", prevention="Inspect seal")
            self.act("worker", "repair_submit", **work)
            if index >= 8:
                self.act("inspector", "repair_reject", id=oid, reason="Adjust seal")
                self.act("worker", "repair_submit", **work)
            self.act("inspector", "repair_verify", id=oid)
        year = dt.datetime.now(ZoneInfo("America/Toronto")).year
        row, = service_history.rates(self.db, self.user("manager"), year)
        self.assertEqual((row["completed"], row["first_passed"], row["reworked"]), (10, 8, 2))
        self.assertEqual((row["total"], row["rejected"]), (12, 2))

    def test_rate_cohorts_follow_local_year_and_keep_flow_ids_separate(self):
        worker = self.user("worker")["id"]
        inspector = self.user("inspector")["id"]
        # Toronto's midnight on January 1 is 05:00 UTC.
        before = "2027-01-01T04:59:59+00:00"
        after = "2027-01-01T05:00:00+00:00"
        for flow, rid, decision, timestamp in (
            ("repair", 1, "reject", before), ("repair", 1, "reject", before),
            ("repair", 1, "pass", after), ("pm", 1, "pass", after),
            ("external", 1, "pass", after), ("pm", 2, "reject", after),
        ):
            self.db.execute(
                """INSERT INTO service_events(flow,record_id,kind,actor,actor_name,at,worker,note)
                   VALUES(?,?,?,?,?,?,?,?)""",
                (flow, rid, decision, inspector, "inspector", timestamp, worker, ""),
            )

        def result(year):
            return {r["flow"]: (r["completed"], r["first_passed"], r["reworked"], r["total"], r["rejected"])
                    for r in service_history.rates(self.db, self.user("manager"), year)}

        self.assertEqual(result(2026), {"repair": (0, 0, 0, 2, 2)})
        self.assertEqual(result(2027), {"repair": (1, 0, 1, 1, 0), "pm": (1, 1, 0, 2, 1),
                                        "external": (1, 1, 0, 1, 0)})
        self.assertEqual(result(2028), {})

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

    def test_each_submission_keeps_its_own_deadline_and_delay_reason(self):
        self.today = dt.date(2026, 12, 4)  # Friday
        self.plan("2026-12-04")
        task, = self.listed(maintenance)["tasks"]
        oid = task["id"]
        self.act("worker", "pm_complete", id=oid, note="First visit")
        self.today = dt.date(2026, 12, 7)  # Monday of the following week
        self.act("inspector", "pm_reject", id=oid, reason="Adjust seal", rework_due="2026-12-09")
        self.assertEqual(self.listed(maintenance)["tasks"][0]["submission_deadline"], "2026-12-09")
        self.today = dt.date(2026, 12, 9)
        self.act("worker", "pm_complete", id=oid, note="Adjusted")
        self.act("inspector", "pm_reject", id=oid, reason="Replace seal", rework_due="2026-12-10")
        self.today = dt.date(2026, 12, 11)
        for reason in ({}, {"rework_delay_reason": "   "}, {"delay_reason": "Old field"}):
            with self.subTest(reason=reason), self.assertRaises(core.RuleError):
                self.act("worker", "pm_complete", id=oid, **reason)
        task, = self.listed(maintenance)["tasks"]
        self.assertEqual((task["status"], len(task["history"])), ("open", 4))
        self.act("worker", "pm_complete", id=oid, note="Replaced", rework_delay_reason="Part arrived late")
        self.act("inspector", "pm_verify", id=oid, frequency="ok")
        history = self.listed(maintenance)["tasks"][0]["history"]
        self.assertEqual([(h["deadline"], h["timeliness"], h["delay_reason"])
                          for h in history if h["kind"] == "submit"], [
            ("2026-12-06", "on_time", ""), ("2026-12-09", "on_time", ""),
            ("2026-12-10", "late", "Part arrived late")])
        self.assertEqual([h["deadline"] for h in history if h["kind"] == "reject"],
                         ["2026-12-09", "2026-12-10"])

    def test_late_first_submission_and_deadline_validation_on_return(self):
        self.plan("2026-11-26")
        oid = self.listed(maintenance)["tasks"][0]["id"]
        self.today = dt.date(2026, 11, 30)
        self.act("worker", "pm_complete", id=oid, delay_reason="Equipment in use")
        for due in ("", "2026-11-29", "2026-11-31", "20261130", None):
            with self.subTest(due=due), self.assertRaises(core.RuleError):
                self.act("inspector", "pm_reject", id=oid, reason="Check again", rework_due=due)
        self.act("inspector", "pm_reject", id=oid, reason="Check again")
        self.today = dt.date(2026, 12, 7)
        self.act("worker", "pm_complete", id=oid)
        first, rejection, redo = self.listed(maintenance)["tasks"][0]["history"]
        self.assertEqual((first["deadline"], first["timeliness"], first["delay_reason"]),
                         ("2026-11-29", "late", "Equipment in use"))
        self.assertEqual((rejection["deadline"], redo["deadline"], redo["timeliness"]),
                         ("2026-12-07", "2026-12-07", "on_time"))

    def test_existing_return_without_deadline_remains_submittable(self):
        self.plan(self.today.isoformat())
        oid = self.listed(maintenance)["tasks"][0]["id"]
        self.act("worker", "pm_complete", id=oid)
        self.act("inspector", "pm_reject", id=oid, reason="Check alignment")
        # Simulate the on-disk event schema from before deadline tracking was added.
        with self.db:
            self.db.execute("ALTER TABLE service_events DROP COLUMN timeliness")
            self.db.execute("ALTER TABLE service_events DROP COLUMN deadline")
            self.db.execute("UPDATE service_events SET at='2026-11-30T04:59:59+00:00' WHERE kind='submit'")
        core.initialize(self.path)
        self.today = dt.date(2026, 12, 10)
        task, = self.listed(maintenance)["tasks"]
        self.assertIsNone(task["submission_deadline"])
        self.assertEqual((task["history"][0]["deadline"], task["history"][0]["timeliness"]),
                         ("2026-11-29", "on_time"))
        self.assertEqual(task["history"][-1]["note"], "Check alignment")
        for old_timestamp in ("2026-11-30T02:00:00", "unavailable"):
            with self.db:
                self.db.execute("UPDATE service_events SET at=? WHERE kind='submit'", (old_timestamp,))
            first = self.listed(maintenance)["tasks"][0]["history"][0]
            self.assertIsNone(first["timeliness"])
        self.act("worker", "pm_complete", id=oid, note="Realigned")
        redo = self.listed(maintenance)["tasks"][0]["history"][-1]
        self.assertEqual((redo["deadline"], redo["timeliness"], redo["delay_reason"]), (None, None, ""))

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
        png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWO8AAAAASUVORK5CYII="
        oid = self.act("manager", "repair_create", equipment="Sink", location="Packing",
                       issue="Joint leak", photo=png)["id"]
        work = dict(id=oid, work="Replace seal", cause="Wear", prevention="Inspect monthly")
        with self.assertRaises(core.RuleError):
            self.act("worker", "repair_submit", photo="not an image", **work)
        self.assertEqual(self.listed(repairs)["orders"][0]["status"], "open")
        self.act("worker", "repair_submit", photo=png, **work)
        first_revision = self.listed(repairs)["orders"][0]["history"][-1]["id"]
        self.act("inspector", "repair_reject", id=oid, revision=first_revision, reason="Leak", photo=png)
        self.act("worker", "repair_submit", **work)
        with self.assertRaises(core.RuleError):
            self.act("inspector", "repair_verify", id=oid, revision=first_revision)
        self.act("inspector", "repair_verify", id=oid)
        record = self.listed(repairs)["orders"][0]
        evidence = [h["photo_id"] for h in record["history"]]
        self.assertEqual(record["history"][0]["kind"], "request")
        self.assertEqual(evidence[:3], [h["id"] for h in record["history"][:3]])
        self.assertEqual(evidence[3:], [None, None])
        for photo_id in evidence[:3]:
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
