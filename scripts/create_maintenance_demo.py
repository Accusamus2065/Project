"""Build a standalone, local maintenance training database without replacing existing data."""
import base64
import datetime as dt
import os
import sqlite3
import sys
import tempfile
from contextlib import closing, contextmanager, nullcontext
from pathlib import Path
from unittest.mock import patch
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from harvest import core, maintenance, service_history, service_photos


@contextmanager
def scenario_time(day, hour=9, minute=0):
    """Run historical sample actions with matching Toronto business dates and audit timestamps."""
    instant = dt.datetime.combine(day, dt.time(hour, minute), ZoneInfo("America/Toronto"))

    class ScenarioTime(dt.datetime):
        @classmethod
        def now(cls, tz=None):
            return instant.astimezone(tz) if tz else instant.astimezone().replace(tzinfo=None)

    with patch.object(dt, "datetime", ScenarioTime):
        yield


def populate(db, *, existing_manager=False):
    password = core.password_hash("Harvest2026!")
    for username, name, role, create, work, verify in (
        ("manager", "陈经理", "manager", 0, 0, 0),
        ("tech", "林师傅", "employee", 1, 1, 0),
        ("inspect", "周检查员", "employee", 0, 0, 1),
        ("tech2", "吴师傅", "employee", 1, 1, 0),
        ("inspect2", "徐检查员", "employee", 0, 0, 1),
    ):
        if username == "manager" and existing_manager:
            continue
        db.execute("""INSERT INTO users(username,name,role,rate,password,repair_create_access,
            repair_work_access,repair_verify_access) VALUES(?,?,?,0,?,?,?,?)""",
                   (username, name, role, password, create, work, verify))
    users = {r["username"]: r for r in db.execute("SELECT * FROM users")}

    def act(who, action, **data):
        return core.mutate(db, users[who], action, data)["id"]

    def asset(name, category, model, description):
        return act("manager", "pm_equipment", name=name, category=category, model=model, description=description)

    today = core.business_today()
    monday = today - dt.timedelta(days=today.weekday())
    setup_day = monday - dt.timedelta(weeks=3)
    with scenario_time(setup_day):
        air = asset("一号空压机", "供气", "YH-10ZV", "包装线供气，位于东侧机房。")
        washer = asset("周转筐清洗机", "清洗", "SPX4600", "清洗间进水管路。")
        conveyor = asset("分拣输送带", "输送", "CV-220", "包装间输送成品筐。")
        cooler = asset("冷库风机", "制冷", "FC-02", "二号冷库蒸发器风机。")
        boiler = asset("蒸汽锅炉", "加热", "ST-80", "第三方定期检查。")
        spare = asset("备用地面刷洗机", "清洗", "JVC50", "存放于工具间，可测试重新启用。")

    def plan(eq, content, day, unit="months", interval=1):
        return act("manager", "pm_plan", equipment_id=eq, content=content, next_due=day.isoformat(),
                   unit=unit, interval=interval)

    with scenario_time(setup_day, 10):
        plan(air, "检查油位及压力表读数", monday + dt.timedelta(days=3))
        plan(conveyor, "校验输送带张紧度", monday - dt.timedelta(days=4))
        review = plan(cooler, "检查风机振动并清洁护网", monday)
        closed = plan(washer, "检查喷头并清理滤网", monday)
        plan(boiler, "检查维护标签和巡检记录", monday + dt.timedelta(days=8))
        plan(spare, "检查刷盘磨损", monday + dt.timedelta(days=15))
        act("manager", "pm_retire", id=spare)
        # Use a completed Friday/Monday pair even if the lab is opened early on Monday.
        friday = monday - dt.timedelta(days=10 if today == monday else 3)
        previous_friday = friday - dt.timedelta(weeks=1)
        on_time = plan(washer, "清洗机进水接头复查", friday)
        late = plan(air, "检查排气软管固定夹", previous_friday)
        reinspection = plan(cooler, "复查风机护网固定点", previous_friday)

    def task_for(plan_id):
        maintenance.synchronize(db)
        return db.execute("SELECT id FROM pm_tasks WHERE plan_id=? ORDER BY due", (plan_id,)).fetchone()[0]

    image = Path(__file__).with_name("fixtures").joinpath("washer-inlet.png").read_bytes()
    evidence = base64.b64encode(image).decode("ascii")
    with scenario_time(previous_friday, 10):
        act("tech", "pm_complete", id=task_for(late), note="已检查排气软管，固定夹已紧固。")
        act("tech", "pm_complete", id=task_for(reinspection), note="已清洗护网并核对螺丝。")
    with scenario_time(previous_friday + dt.timedelta(days=3), 11):
        act("inspect", "pm_reject", id=task_for(late), reason="第二个固定夹仍有松动，请复查。",
            rework_due=(today - dt.timedelta(days=1)).isoformat())
        act("inspect", "pm_reject", id=task_for(reinspection), reason="请补装右上角防松垫片。",
            rework_due=friday.isoformat())
    with scenario_time(friday, 14):
        act("tech", "pm_complete", id=task_for(reinspection), note="更换垫片后四处固定点均已复查。")
        act("tech", "pm_complete", id=task_for(on_time), note="完成清洗并试机。")
    with scenario_time(friday + dt.timedelta(days=3), 10):
        act("inspect", "pm_reject", id=task_for(on_time), reason="进水接头下沿仍有水珠，请密封后再做一次通水测试。附模拟检查图。",
            rework_due=(today + dt.timedelta(days=4)).isoformat(), photo=evidence)
    for pid in (review, closed):
        task = task_for(pid)
        act("tech", "pm_complete", id=task, note="已清洁，试运行正常。")
        if pid == closed:
            act("inspect", "pm_verify", id=task, frequency="adjust", note="使用频率增加，建议缩短保养间隔。")

    def repair(eq, location, issue):
        return act("tech", "repair_create", equipment_id=eq, location=location, issue=issue)

    def submit(oid, work, cause, prevention):
        act("tech", "repair_submit", id=oid, work=work, cause=cause, prevention=prevention)

    repair(air, "东侧机房", "运行时有间歇异响，请排查。")
    oid = repair(washer, "清洗间", "进水接头有渗水。")
    submit(oid, "更换密封圈", "密封圈老化", "每周检查接头")
    act("inspect", "repair_reject", id=oid, reason="接头下沿仍有水珠，请重新密封并做通水测试。附件为模拟示意图。",
        photo=evidence)
    oid = repair(conveyor, "包装间", "导向轮偏移。")
    submit(oid, "调整导向轮并试运行", "固定件松动", "例行检查紧固标记")
    oid = repair(cooler, "二号冷库", "护网固定螺丝缺失。")
    submit(oid, "补装螺丝", "紧固件脱落", "巡检护网")
    act("inspect", "repair_reject", id=oid, reason="请补齐防松垫圈。")
    submit(oid, "已安装防松垫圈，复查四处固定点", "垫圈未装齐", "将垫圈列入检查清单")
    act("inspect", "repair_verify", id=oid)

    # A complete ten-order repair cohort for the second technician's performance report.
    cases = (
        (air, "机房", "油位观察窗模糊", "清洁观察窗"),
        (washer, "清洗间", "喷头出水偏斜", "清洁并调整喷头"),
        (conveyor, "包装间", "边挡板松动", "紧固边挡板"),
        (cooler, "冷库", "护网固定点松动", "紧固风机护网"),
        (boiler, "锅炉房", "巡检标签架损坏", "更换标签架"),
        (air, "机房", "防振垫老化", "更换防振垫"),
        (washer, "清洗间", "排水滤网堵塞", "清洁排水滤网"),
        (conveyor, "包装间", "检修盖异响", "调整检修盖搭扣"),
        (cooler, "冷库", "集水盘排水不畅", "疏通排水管"),
        (washer, "清洗间", "进水管固定环变形", "更换固定环"),
    )
    def work_time(day, hour):
        # On January 1 the examples all belong to today. Use real time for those actions.
        return scenario_time(day, hour) if day < today else nullcontext()

    for index, (eq, location, issue, fix) in enumerate(cases):
        # Keep the cohort within one reporting year even when started in early January.
        day = max(dt.date(today.year, 1, 1), today - dt.timedelta(days=len(cases)-index))
        with work_time(day, 8):
            ticket = repair(eq, location, issue)
        work = dict(id=ticket, work=fix, cause=issue, prevention="下次巡检复查该处。")
        with work_time(day, 10):
            act("tech2", "repair_submit", **work)
        if index >= 8:
            with work_time(day, 11):
                act("inspect", "repair_reject", id=ticket, reason="请补做满负荷试运行并登记结果。")
            with work_time(day, 13):
                act("tech2", "repair_submit", **{**work, "work":fix+"，满负荷试运行正常。"})
        with work_time(day, 14):
            act("inspect", "repair_verify", id=ticket)

    def handoff(oid, user, reason):
        opts = service_history.transfer_options(db, users["manager"], "external", oid)
        act("manager", "service_transfer", flow="external", id=oid, to_id=users[user]["id"],
            revision=opts["revision"], reason=reason)

    for eq, stage in ((boiler, "planned"), (air, "booked"), (cooler, "review"), (washer, "closed")):
        reminder = today if stage == "planned" else today - dt.timedelta(days=4)
        with scenario_time(today - dt.timedelta(days=5), 10):
            oid = act("manager", "external_create", equipment_id=eq, remind_on=reminder.isoformat())
        if stage != "planned":
            day = today + dt.timedelta(days=1) if stage == "booked" else today - dt.timedelta(days=3)
            with scenario_time(today - dt.timedelta(days=4), 14):
                act("tech", "external_book", id=oid, appointment=day.isoformat()+"T09:30")
        if stage in ("review", "closed"):
            with scenario_time(today - dt.timedelta(days=3), 11):
                act("tech", "external_visit", id=oid, note="服务人员已完成现场检查。")
        if stage == "closed":
            with scenario_time(today - dt.timedelta(days=2), 9):
                act("inspect", "external_reject", id=oid, reason="请供应商补交复测记录，并登记到场时间。")
            with scenario_time(today - dt.timedelta(days=2), 10):
                handoff(oid, "tech2", "原到场登记人休假，由吴师傅跟进供应商复测。")
            with scenario_time(today - dt.timedelta(days=1), 10):
                act("tech2", "external_visit", id=oid, note="已登记供应商复测到场，复测记录齐全。")
            with scenario_time(today - dt.timedelta(days=1), 11):
                handoff(oid, "inspect2", "周检查员轮休，由徐检查员核对第三方报告。")
            with scenario_time(today - dt.timedelta(days=1), 15):
                act("inspect2", "external_verify", id=oid, report_received="yes")


def main():
    target = Path(sys.argv[1]) if len(sys.argv)>1 else ROOT / "data/maintenance-practice.sqlite3"
    if service_photos.settings(os.environ) != 'local':
        raise SystemExit("请在本地环境中创建练习库。")
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists():
        raise SystemExit(f"保留现有数据，请指定新的演示库文件名：{target}")
    with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
        path = Path(tmp) / "demo.sqlite3"
        core.initialize(path)
        with closing(core.connect(path)) as db, db:
            populate(db)
        snapshot = Path(tmp) / "snapshot.sqlite3"
        with closing(core.connect(path)) as source, closing(sqlite3.connect(snapshot)) as output:
            source.backup(output)
            objects = source.execute('SELECT digest,mime FROM service_photo_objects')
            existing = service_photos.Store(path)
            destination = service_photos.Store(target)
            for digest, mime in objects:
                destination.write(digest, existing.read(digest), mime)
            output.execute("PRAGMA journal_mode=DELETE")
        os.link(snapshot, target)
    print(target.resolve())


if __name__ == "__main__":
    main()
