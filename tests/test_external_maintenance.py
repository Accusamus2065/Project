"""External service records, reminders, report receipt and independent verification."""
import datetime as dt
import json
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from harvest import core, external_maintenance, repairs


class ExternalMaintenance(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        path = Path(directory) / "factory.sqlite"
        core.initialize(path)
        self.db = self.enterContext(closing(core.connect(path)))
        for name, role, work, verify in [
            ("manager", "manager", 0, 0), ("supervisor", "employee", 1, 1),
            ("inspector", "employee", 0, 1), ("ordinary", "employee", 0, 0)
        ]:
            self.db.execute("""INSERT INTO users(username,name,role,password,rate,
                repair_work_access,repair_verify_access) VALUES(?,?,?,'unused',0,?,?)""",
                (name, name, role, work, verify))
        self.db.commit()
        for equipment in ("Boiler","Forklift","冷藏机组"):
            self.act("manager","pm_equipment",name=equipment,category="设备")
        self.today = dt.date(2026, 10, 6)
        self.enterContext(patch.object(core, "business_today", side_effect=lambda: self.today))

    def user(self, name):
        return self.db.execute("SELECT * FROM users WHERE username=?", (name,)).fetchone()

    def act(self, actor, action, **values):
        with self.db:
            return core.mutate(self.db, self.user(actor), action, values)

    def pending(self, name):
        user = self.user(name)
        return external_maintenance.pending_count(self.db, user, repairs.permissions(self.db, user))

    def orders(self, name="manager"):
        return external_maintenance.listing(self.db, self.user(name))["orders"]

    def test_lifecycle_reminders_and_required_independent_verification(self):
        oid = self.act("manager", "external_create", equipment="Boiler", remind_on="2026-10-07")["id"]
        self.assertEqual(self.pending("supervisor"), 0)
        self.today = dt.date(2026, 10, 7)
        self.assertEqual(self.pending("supervisor"), 1)
        self.today = dt.date(2026, 10, 9)
        self.assertEqual(self.pending("supervisor"), 1)
        for action, values in [("external_visit", {}), ("external_verify", {"report_received":"yes"})]:
            with self.subTest(action=action), self.assertRaises(core.RuleError):
                self.act("manager", action, id=oid, **values)
        self.act("supervisor", "external_book", id=oid, appointment="2026-10-09T10:30")
        self.assertEqual(self.orders()[0]["status"], "booked")
        self.assertEqual(self.pending("supervisor"), 1)
        self.act("supervisor", "external_visit", id=oid)
        self.assertEqual(self.orders()[0]["status"], "review")
        self.assertEqual(self.pending("supervisor"), 0)
        self.assertEqual(self.pending("inspector"), 1)
        for actor, fields in [("supervisor", {"report_received":"yes"}), ("inspector", {}),
                              ("inspector", {"report_received":"no"})]:
            with self.subTest(actor=actor, fields=fields), self.assertRaises(core.RuleError):
                self.act(actor, "external_verify", id=oid, **fields)
        self.assertEqual(self.pending("inspector"), 1)
        self.act("inspector", "external_verify", id=oid, report_received="yes")
        completed = self.orders()[0]
        self.assertEqual(completed["status"], "closed")
        self.assertEqual(self.pending("inspector"), 0)
        for action, fields in [("external_visit", {}), ("external_verify", {"report_received":"yes"}),
                               ("external_book", {"appointment":"2026-10-09T12:00"})]:
            with self.subTest(action=action), self.assertRaises(core.RuleError):
                self.act("manager", action, id=oid, **fields)
        self.assertEqual(self.orders()[0], completed)
        self.assertEqual([r[0] for r in self.db.execute(
            "SELECT action FROM audit WHERE action LIKE 'external_%' ORDER BY id")],
            ["external_create","external_book","external_visit","external_verify"])

    def test_dates_names_permissions_and_revocation(self):
        with self.assertRaises(core.RuleError):
            self.orders("ordinary")
        for user, equip, remind_on in [("ordinary", "Boiler", "2026-10-07"),
                                      ("inspector", "Boiler", "2026-10-07"),
                                      ("supervisor", " ", "2026-10-07"),
                                      ("manager", "Boiler", "2026-02-30")]:
            with self.subTest(user=user, equip=equip, date=remind_on), self.assertRaises(core.RuleError):
                self.act(user, "external_create", equipment=equip, remind_on=remind_on)
        self.assertEqual(self.orders(), [])
        oid = self.act("supervisor", "external_create", equipment="Forklift", remind_on="2026-10-06")["id"]
        for actor, value in [("supervisor", "garbage"), ("inspector", "2026-10-06T09:00")]:
            with self.subTest(actor=actor), self.assertRaises(core.RuleError):
                self.act(actor, "external_book", id=oid, appointment=value)
        mechanic = self.user("supervisor")
        self.act("manager", "user", id=mechanic["id"], name="supervisor", rate=0, repair_work_access=0)
        with self.assertRaises(core.RuleError):
            self.act("supervisor", "external_book", id=oid, appointment="2026-10-06T09:00")
        self.assertEqual(self.orders()[0]["status"], "planned")

    def test_reschedule_preserves_history_and_rejects_stale_appointment(self):
        oid = self.act("supervisor", "external_create", equipment="冷藏机组", remind_on="2026-10-06")["id"]
        original, changed = "2026-10-12T15:30", "2026-10-13T08:45"
        self.act("supervisor", "external_book", id=oid, appointment=original)
        self.act("manager", "external_book", id=oid, appointment=changed, previous_appointment=original)
        with self.assertRaises(core.RuleError):
            self.act("supervisor", "external_book", id=oid, appointment="2026-10-14T11:00",
                     previous_appointment=original)
        order = self.orders()[0]
        self.assertEqual((order["status"],order["appointment"],order["booked_by"]), ("booked",changed,"manager"))
        entries = self.db.execute("SELECT detail FROM audit WHERE action='external_book' ORDER BY id").fetchall()
        self.assertEqual(len(entries), 2)
        last = json.loads(entries[-1]["detail"])
        self.assertEqual((last["previous_appointment"],last["appointment"]), (original,changed))
