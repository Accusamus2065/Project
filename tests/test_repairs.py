import datetime as dt
import json
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

from harvest import core, repairs, service_history


class RepairWorkflow(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        path = Path(directory) / "repairs.sqlite"
        core.initialize(path)
        self.db = self.enterContext(closing(core.connect(path)))
        for name in ("manager", "requester", "technician", "inspector", "other"):
            role = "manager" if name == "manager" else "employee"
            self.db.execute(
                "INSERT INTO users(role, username, name, rate, password) VALUES(?, ?, ?, 0, 'unused')",
                (role, name, name),
            )
        self.db.commit()
        self.grant("requester", repair_create_access=1)
        self.grant("technician", repair_work_access=1, repair_verify_access=1)
        self.grant("inspector", repair_verify_access=1)
        self.act("manager","pm_equipment",name="水龙头",category="水务")
        self.issue = dict(equipment="水龙头", location="三号蘑菇房门口", issue="接口漏水")
        self.repair = dict(work="更换水龙头", cause="密封圈老化", prevention="定期检查")

    def user(self, name):
        return self.db.execute("SELECT * FROM users WHERE username=?", (name,)).fetchone()

    def act(self, actor, action, **fields):
        with self.db:
            return core.mutate(self.db, self.user(actor), action, fields)

    def grant(self, name, **permissions):
        self.act("manager", "user", id=self.user(name)["id"], name=name, rate=0, **permissions)

    def pending(self, name):
        user = self.user(name)
        return repairs.pending_count(self.db, user, repairs.permissions(self.db, user))

    def test_annual_export_numbers_follow_toronto_acceptance_time(self):
        for flow in ("repair", "pm", "external"):
            with self.subTest(flow=flow):
                records = [
                    dict(id=14, status="closed", verified="2027-01-01T04:59:00.000002Z"),
                    dict(id=22, status="closed", verified="2027-01-01T04:59:00.000001Z"),
                    dict(id=30, status="closed", verified="2027-01-01T05:00:00Z"),
                    dict(id=1, status="review", verified=None, created="2026-06-10T10:30:00Z",
                         due="2026-06-10", remind_on="2026-06-10"),
                ]
                service_history.number_annual_orders(flow, records, {r["id"]: r for r in records})
                self.assertEqual([(r["annual_year"], r["annual_number"], r["provisional"]) for r in records],
                                 [("2026", 2, False), ("2026", 1, False), ("2027", 1, False), ("2026", 3, True)])

    def test_annual_number_is_shared_across_permissions(self):
        mine = self.act("requester", "repair_create", **self.issue)["id"]
        other = self.act("manager", "repair_create", **self.issue)["id"]
        for key in (other, mine):
            self.act("technician", "repair_submit", id=key, **self.repair)
            self.act("inspector", "repair_verify", id=key)
        visible = repairs.listing(self.db, self.user("requester"))["orders"]
        self.assertEqual([(r["id"], r["annual_number"]) for r in visible], [(mine, 2)])
        manager = repairs.listing(self.db, self.user("manager"))["orders"]
        self.assertEqual({r["id"]: r["annual_number"] for r in manager}, {mine: 2, other: 1})

    def test_order_requires_repair_then_independent_verification(self):
        order_id = self.act("requester", "repair_create", **self.issue)["id"]
        self.assertEqual((self.pending("technician"), self.pending("inspector")), (1, 0))
        with self.assertRaises(core.RuleError):
            self.act("inspector", "repair_verify", id=order_id)
        for key in self.repair:
            with self.subTest(required=key), self.assertRaises(core.RuleError):
                self.act("technician", "repair_submit", id=order_id, **{**self.repair, key: " "})
        self.act("technician", "repair_submit", id=order_id, **self.repair)
        self.assertEqual((self.pending("technician"), self.pending("inspector")), (0, 1))
        with self.assertRaises(core.RuleError):
            self.act("technician", "repair_verify", id=order_id)
        with self.assertRaises(core.RuleError):
            self.act("technician", "repair_submit", id=order_id, **self.repair)
        self.act("inspector", "repair_verify", id=order_id)
        with self.assertRaises(core.RuleError):
            self.act("inspector", "repair_verify", id=order_id)
        order = repairs.listing(self.db, self.user("manager"))["orders"][0]
        self.assertEqual(self.pending("inspector"), 0)
        self.assertEqual(order["status"], "closed")
        self.assertEqual((order["created_by"], order["repaired_by"], order["verified_by"]),
                         ("requester", "technician", "inspector"))
        times = [dt.datetime.fromisoformat(order[key]) for key in ("created", "repaired", "verified")]
        self.assertTrue(all(t.tzinfo for t in times))
        self.assertEqual(times, sorted(times))
        audit = self.db.execute("SELECT action,actor,detail FROM audit WHERE action LIKE 'repair_%' ORDER BY id").fetchall()
        self.assertEqual([r["action"] for r in audit], ["repair_create", "repair_submit", "repair_verify"])
        self.assertEqual([r["actor"] for r in audit],
                         [self.user(name)["id"] for name in ("requester", "technician", "inspector")])
        self.assertTrue(all(json.loads(r["detail"])["order_id"] == order_id for r in audit))
        for key, value in {**self.issue, **self.repair}.items():
            self.assertEqual(order[key], value)

    def test_separate_permissions_and_revocation(self):
        with self.assertRaises(core.RuleError):
            self.act("other", "repair_create", **self.issue)
        for key in self.issue:
            with self.subTest(required=key), self.assertRaises(core.RuleError):
                self.act("requester", "repair_create", **{**self.issue, key: ""})
        order_id = self.act("requester", "repair_create", **self.issue)["id"]
        with self.assertRaises(core.RuleError):
            self.act("requester", "repair_submit", id=order_id, **self.repair)
        self.grant("technician", repair_work_access=0)
        with self.assertRaises(core.RuleError):
            self.act("technician", "repair_submit", id=order_id, **self.repair)
        self.act("manager", "repair_submit", id=order_id, **self.repair)
        with self.assertRaises(core.RuleError):
            self.act("manager", "repair_verify", id=order_id)
        with self.assertRaises(core.RuleError):
            self.act("requester", "repair_verify", id=order_id)
        self.act("inspector", "repair_verify", id=order_id)

    def test_requesters_see_only_their_orders(self):
        personal = self.act("requester", "repair_create", **self.issue)["id"]
        separate = self.act("manager", "repair_create", **self.issue)["id"]
        visible = lambda name: {r["id"] for r in repairs.listing(self.db, self.user(name))["orders"]}
        self.assertEqual(visible("requester"), {personal})
        self.assertEqual(visible("technician"), {personal, separate})
        with self.assertRaises(core.RuleError):
            visible("other")
