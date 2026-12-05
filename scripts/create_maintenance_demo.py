"""Build a standalone, local maintenance training database without replacing existing data."""
import base64
import datetime as dt
import os
import sqlite3
import sys
import tempfile
from contextlib import closing
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from harvest import core, service_photos


def populate(db):
    password = core.password_hash("Harvest2026!")
    for username, name, role, create, work, verify in (
        ("manager", "陈经理", "manager", 0, 0, 0),
        ("tech", "林师傅", "employee", 1, 1, 0),
        ("inspect", "周检查员", "employee", 0, 0, 1),
    ):
        db.execute("""INSERT INTO users(username,name,role,rate,password,repair_create_access,
            repair_work_access,repair_verify_access) VALUES(?,?,?,0,?,?,?,?)""",
                   (username, name, role, password, create, work, verify))
    users = {r["username"]: r for r in db.execute("SELECT * FROM users")}

    def act(who, action, **data):
        return core.mutate(db, users[who], action, data)["id"]

    def asset(name, category, model, description):
        return act("manager", "pm_equipment", name=name, category=category, model=model, description=description)

    air = asset("一号空压机", "供气", "YH-10ZV", "包装线供气，位于东侧机房。")
    washer = asset("周转筐清洗机", "清洗", "SPX4600", "清洗间进水管路。")
    conveyor = asset("分拣输送带", "输送", "CV-220", "包装间输送成品筐。")
    cooler = asset("冷库风机", "制冷", "FC-02", "二号冷库蒸发器风机。")
    boiler = asset("蒸汽锅炉", "加热", "ST-80", "第三方定期检查。")
    spare = asset("备用地面刷洗机", "清洗", "JVC50", "存放于工具间，可测试重新启用。")
    today = core.business_today()
    monday = today - dt.timedelta(days=today.weekday())

    def plan(eq, content, day, unit="months", interval=1):
        return act("manager", "pm_plan", equipment_id=eq, content=content, next_due=day.isoformat(),
                   unit=unit, interval=interval)

    plan(air, "检查油位及压力表读数", monday + dt.timedelta(days=3))
    plan(conveyor, "校验输送带张紧度", monday - dt.timedelta(days=4))
    review = plan(cooler, "检查风机振动并清洁护网", monday)
    closed = plan(washer, "检查喷头并清理滤网", monday)
    plan(boiler, "检查维护标签和巡检记录", monday + dt.timedelta(days=8))
    plan(spare, "检查刷盘磨损", monday + dt.timedelta(days=15))
    act("manager", "pm_retire", id=spare)
    for pid in (review, closed):
        task = db.execute("SELECT id FROM pm_tasks WHERE plan_id=?", (pid,)).fetchone()[0]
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
    image = Path(__file__).with_name("fixtures").joinpath("washer-inlet.png").read_bytes()
    act("inspect", "repair_reject", id=oid, reason="接头下沿仍有水珠，请重新密封并做通水测试。附件为模拟示意图。",
        photo=base64.b64encode(image).decode("ascii"))
    oid = repair(conveyor, "包装间", "导向轮偏移。")
    submit(oid, "调整导向轮并试运行", "固定件松动", "例行检查紧固标记")
    oid = repair(cooler, "二号冷库", "护网固定螺丝缺失。")
    submit(oid, "补装螺丝", "紧固件脱落", "巡检护网")
    act("inspect", "repair_reject", id=oid, reason="请补齐防松垫圈。")
    submit(oid, "已安装防松垫圈，复查四处固定点", "垫圈未装齐", "将垫圈列入检查清单")
    act("inspect", "repair_verify", id=oid)

    for eq, stage in ((boiler, "planned"), (air, "booked"), (cooler, "review"), (washer, "closed")):
        oid = act("manager", "external_create", equipment_id=eq, remind_on=today.isoformat())
        if stage != "planned":
            day = today + dt.timedelta(days=1) if stage == "booked" else today - dt.timedelta(days=1)
            act("tech", "external_book", id=oid, appointment=day.isoformat()+"T09:30")
        if stage in ("review", "closed"):
            act("tech", "external_visit", id=oid, note="服务人员已完成现场检查。")
        if stage == "closed":
            act("inspect", "external_verify", id=oid, report_received="yes")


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
