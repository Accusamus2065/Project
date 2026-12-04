"""Preventive maintenance against an isolated database and a controlled factory date."""
import datetime as dt
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from threading import Barrier
from unittest.mock import patch

from harvest import core, maintenance


class PreventiveMaintenance(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.path = Path(directory) / "factory.sqlite"
        core.initialize(self.path)
        self.db = self.enterContext(closing(core.connect(self.path)))
        for name, role, work, verify in [
            ("boss", "manager", 0, 0), ("mechanic", "employee", 1, 1),
            ("inspector", "employee", 0, 1), ("ordinary", "employee", 0, 0)
        ]:
            self.db.execute("""INSERT INTO users(username,name,role,password,rate,
                repair_work_access,repair_verify_access) VALUES(?,?,?,'unused',0,?,?)""",
                (name, name, role, work, verify))
        self.db.commit()
        self.day = dt.date(2026, 1, 15)
        self.enterContext(patch.object(core, "business_today", side_effect=lambda: self.day))
        self.equipment = dict(category="空压机", name="一号空压机", model="YH-10ZV", description="给包装线供气")
        self.eq = self.act("boss", "pm_equipment", **self.equipment)["id"]

    def user(self, name):
        return self.db.execute("SELECT * FROM users WHERE username=?", (name,)).fetchone()

    def act(self, user, action, **values):
        with self.db:
            return core.mutate(self.db, self.user(user), action, values)

    def view(self, name="boss"):
        with self.db:
            return maintenance.listing(self.db, self.user(name))

    def plan(self, due, unit="weeks", interval=2, **changes):
        fields = dict(equipment_id=self.eq, content="清洁过滤器", next_due=due, unit=unit, interval=interval)
        return self.act("boss", "pm_plan", **{**fields, **changes})["id"]

    def test_periods_accumulate_once_and_earlier_records_survive_rescheduling(self):
        pid = self.plan("2026-01-15")
        initial = self.view()["tasks"][0]
        self.day = dt.date(2026, 1, 29)
        rows = self.view()["tasks"]
        self.assertEqual(sorted(t["due"] for t in rows), ["2026-01-15", "2026-01-29"])
        self.assertEqual(self.view()["tasks"], rows)
        self.act("mechanic", "pm_complete", id=initial["id"], note="更换滤网", delay_reason="等待配件")
        self.act("inspector", "pm_verify", id=initial["id"], frequency="adjust", note="更新频率")
        history = next(t for t in self.view()["tasks"] if t["id"] == initial["id"])
        self.assertEqual(history["status"], "closed")
        self.plan("2026-02-20", "months", 1, id=pid, content="每月检查油位")
        self.act("boss", "pm_equipment", id=self.eq, **{**self.equipment, "name": "更新后的名称"})
        tasks = self.view()["tasks"]
        self.assertEqual(next(t for t in tasks if t["id"] == initial["id"]), history)
        self.assertEqual([t["status"] for t in tasks if t["due"] == "2026-01-29"], ["open"])
        self.day = dt.date(2026, 2, 20)
        self.assertIn("2026-02-20", [t["due"] for t in self.view()["tasks"]])

    def test_month_end_and_multiple_plans_retirement(self):
        self.plan("2026-01-31", "months", 1)
        self.plan("2026-02-01", "months", 6, content="半年检查机油")
        self.day = dt.date(2026, 3, 31)
        rows = self.view()["tasks"]
        self.assertEqual(sorted(t["due"] for t in rows),
                         ["2026-01-31", "2026-02-01", "2026-02-28", "2026-03-31"])
        self.act("boss", "pm_retire", id=self.eq)
        self.day = dt.date(2026, 8, 1)
        self.assertEqual(self.view()["tasks"], rows)
        with self.assertRaises(core.RuleError):
            self.plan("2026-08-05")

    def test_authorization_and_completion_and_verification(self):
        self.plan("2026-01-15")
        task = self.view()["tasks"][0]["id"]
        with self.assertRaises(core.RuleError):
            self.act("ordinary", "pm_complete", id=task)
        with self.assertRaises(core.RuleError):
            self.act("mechanic", "pm_retire", id=self.eq)
        with self.assertRaises(core.RuleError):
            self.act("inspector", "pm_verify", id=task, frequency="ok")
        self.act("mechanic", "pm_complete", id=task, note="已清洁")
        with self.assertRaises(core.RuleError):
            self.act("mechanic", "pm_complete", id=task)
        with self.assertRaises(core.RuleError):
            self.act("mechanic", "pm_verify", id=task, frequency="ok")
        with self.assertRaises(core.RuleError):
            self.act("inspector", "pm_verify", id=task, frequency="invalid")
        self.act("inspector", "pm_verify", id=task, frequency="ok")
        with self.assertRaises(core.RuleError):
            self.act("inspector", "pm_verify", id=task, frequency="ok")
        self.assertEqual(self.view()["tasks"][0]["status"], "closed")

    def test_first_visit_after_deadline_preserves_unseen_occurrences(self):
        plan = self.plan("2026-01-16", "days", 2)
        self.assertEqual({t["due"] for t in self.view()["tasks"]}, {"2026-01-16", "2026-01-18"})
        self.day = dt.date(2026, 1, 19)
        # A manager's first action after the weekend can be a schedule change.
        self.plan("2026-01-30", "weeks", 1, id=plan, content="新维护步骤")
        tasks = self.view()["tasks"]
        self.assertEqual({(t["due"], t["content"]) for t in tasks},
                         {(f"2026-01-{day}", "清洁过滤器") for day in (16, 18, 20, 22, 24)})
        self.assertEqual(next(p for p in self.view()["plans"] if p["id"] == plan)["next_due"], "2026-01-30")
        for values in ({"next_due": "2026-02-30"}, {"interval": 0}, {"unit": "whenever"}):
            with self.subTest(values=values), self.assertRaises(core.RuleError):
                self.act("boss", "pm_plan", **{**dict(id=plan, equipment_id=self.eq, content="试填",
                         next_due="2026-01-30", interval=1, unit="weeks"), **values})
        self.assertEqual(self.view()["tasks"], tasks)

    def test_simultaneous_reminder_reads_generate_one_task(self):
        self.plan("2026-01-16")
        self.day = dt.date(2026, 1, 16)
        gate = Barrier(2)
        def read_due():
            with closing(core.connect(self.path)) as db, db:
                gate.wait(timeout=5)
                maintenance.synchronize(db)
                return [row["id"] for row in db.execute("SELECT id FROM pm_tasks")]
        with ThreadPoolExecutor(max_workers=2) as pool:
            reads = [pool.submit(read_due) for _ in range(2)]
            first, second = [read.result(timeout=10) for read in reads]
        self.assertEqual(first, second)
        self.assertEqual(len(first), 1)
        self.assertEqual(self.view()["plans"][0]["next_due"], "2026-01-30")

    def test_content_change_keeps_month_end_anchor_and_clears_frequency_prompt(self):
        plan = self.plan("2026-01-31", "months", 1)
        self.day = dt.date(2026, 1, 31)
        task = self.view()["tasks"][0]["id"]
        self.act("mechanic", "pm_complete", id=task)
        self.act("inspector", "pm_verify", id=task, frequency="adjust")
        current = self.view()["plans"][0]
        self.assertTrue(current["needs_adjustment"])
        self.plan(current["next_due"], "months", 1, id=plan, content="补充检查步骤")
        self.assertFalse(self.view()["plans"][0]["needs_adjustment"])
        self.day = dt.date(2026, 2, 28)
        self.assertEqual(self.view()["plans"][0]["next_due"], "2026-03-31")
        self.assertEqual(next(t for t in self.view()["tasks"] if t["id"] == task)["frequency"], "adjust")
