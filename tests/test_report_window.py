"""Work-report permissions and the Toronto calendar-day editing window."""
from datetime import datetime, timedelta, timezone
import json
import unittest
from unittest.mock import patch
from zoneinfo import ZoneInfo

from harvest import core
from tests import test_core
from tests.legacy_fixture import workday


TORONTO = ZoneInfo("America/Toronto")


def at_instant(instant):
    class FixedClock(datetime):
        @classmethod
        def now(cls, tz=None):
            if tz is None:
                return instant.astimezone().replace(tzinfo=None)
            return instant.astimezone(tz)

    return patch.object(core.dt, "datetime", FixedClock)


class ReportWindow(unittest.TestCase):
    setUp = test_core.BusinessRules.setUp
    tearDown = test_core.BusinessRules.tearDown
    run_action = test_core.BusinessRules.run_action

    def save(self, actor, day, **fields):
        return self.run_action(actor, "report", {
            "date": day, "piece_hours": 0, "pieces": [],
            "timed": [{"hours": 1, "memo": "清理"}], **fields,
        })

    def authorize_other(self, enabled):
        self.run_action(self.boss, "user", {
            "id": self.other["id"], "name": self.other["name"],
            "rate": 20, "can_correct_reports": int(enabled),
        })
        return self.db.execute("SELECT * FROM users WHERE id=?", (self.other["id"],)).fetchone()

    def test_last_instant_and_midnight_across_calendar_boundaries(self):
        for day, cutoff in (
            ("2026-10-26", "2026-10-28"), ("2026-03-07", "2026-03-09"),
            ("2026-10-31", "2026-11-02"), ("2026-12-31", "2027-01-02"),
        ):
            with self.subTest(day=day):
                start = datetime.fromisoformat(day + "T21:00").replace(tzinfo=TORONTO)
                midnight = datetime.fromisoformat(cutoff).replace(tzinfo=TORONTO).astimezone(timezone.utc)
                with at_instant(start):
                    self.save(self.worker, day)
                with at_instant(midnight - timedelta(microseconds=1)):
                    self.save(self.worker, day, version=1, reason="核对")
                with at_instant(midnight), self.assertRaisesRegex(core.RuleError, "超过次日"):
                    self.save(self.worker, day, version=2, reason="再次核对")

    def test_employee_cannot_create_for_another_day_or_employee(self):
        with workday("2026-10-27"):
            self.save(self.worker, "2026-10-27")
            for fields in ({}, {"version": 1, "reason": "修改"}):
                with self.assertRaisesRegex(core.RuleError, "只能新增当天"):
                    self.save(self.worker, "2026-10-26", **fields)
            with self.assertRaisesRegex(core.RuleError, "只能填写自己"):
                self.save(self.worker, "2026-10-27", user_id=self.other["id"], reason="代填")
            for actor in (self.worker, self.boss, self.authorize_other(True)):
                with self.assertRaises(core.RuleError):
                    self.save(actor, "2026-10-28", reason="提前登记")
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM reports").fetchone()[0], 1)

    def test_historical_corrections_require_authority_and_reason(self):
        day = "2026-10-26"
        target = self.worker["id"]
        with workday("2026-10-30"):
            with self.assertRaisesRegex(core.RuleError, "原因"):
                self.save(self.boss, day, user_id=target)
            self.save(self.boss, day, user_id=target, reason="核实补录")
            with self.assertRaisesRegex(core.RuleError, "超过次日"):
                self.save(self.worker, day, version=1, reason="今天才补的记录")
            lead = self.authorize_other(True)
            self.save(lead, "2026-10-25", user_id=target, reason="补录纸质记录")
            self.save(lead, day, user_id=target, version=1, reason="更正工时")
            audit = self.db.execute("SELECT actor, at, detail FROM audit ORDER BY id DESC LIMIT 1").fetchone()
            detail = json.loads(audit["detail"])
            self.assertEqual((audit["actor"], detail["user_id"], detail["date"], detail["reason"]),
                             (lead["id"], target, day, "更正工时"))
            self.assertTrue(audit["at"])
            lead = self.authorize_other(False)
            with self.assertRaisesRegex(core.RuleError, "只能填写自己"):
                self.save(lead, day, user_id=target, version=2, reason="撤权后修改")
