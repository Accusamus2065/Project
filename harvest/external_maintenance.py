"""External service appointments, attendance and inspection report sign-off."""
import datetime as dt

from . import service_history
from . import core, repairs


def initialize(db):
    db.execute("""CREATE TABLE IF NOT EXISTS external_maintenance (
        id INTEGER PRIMARY KEY, equipment TEXT NOT NULL, remind_on TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('planned','booked','review','closed')),
        created_by TEXT NOT NULL, created TEXT NOT NULL,
        appointment TEXT, booked_by TEXT, booked TEXT,
        visitor_recorder INTEGER REFERENCES users(id), visited_by TEXT, visited TEXT,
        report_received INTEGER NOT NULL DEFAULT 0 CHECK(report_received IN (0,1)),
        verified_by TEXT, verified TEXT,
        CHECK(status<>'closed' OR report_received=1))""")
    if "equipment_id" not in {r["name"] for r in db.execute("PRAGMA table_info(external_maintenance)")}:
        db.execute("ALTER TABLE external_maintenance ADD COLUMN equipment_id INTEGER REFERENCES pm_equipment(id)")
    db.execute("CREATE INDEX IF NOT EXISTS external_maintenance_due ON external_maintenance(status,remind_on)")


def pending_count(db,user,flags):
    return service_history.pending(db,"external",user,flags)


def listing(db,user):
    flags = repairs.permissions(db,user)
    if not (flags["repair"] or flags["verify"]):
        raise core.RuleError("没有第三方维护权限")
    return {"permissions":{"work":flags["repair"],"verify":flags["verify"]},
            "today":core.business_today().isoformat(),
            "orders":service_history.attach(db,"external",[dict(row) for row in db.execute(
                service_history.assigned_records("external")+" ORDER BY remind_on,id")])}


def calendar_value(value, appointment=False):
    try:
        if appointment:
            parsed = dt.datetime.strptime(value,"%Y-%m-%dT%H:%M")
            canonical = parsed.isoformat(timespec="minutes")
        else:
            canonical = dt.date.fromisoformat(value).isoformat()
        if canonical != value:
            raise ValueError
        return canonical
    except (TypeError, ValueError):
        raise core.RuleError("请填写有效的预约时间" if appointment else "请填写有效的提醒日期")


def mutate(db,user,action,data):
    permissions = repairs.permissions(db,user)
    required = {"external_create":"repair","external_book":"repair","external_visit":"repair","external_verify":"verify"}.get(action)
    if not required or not permissions[required]:
        raise core.RuleError("没有此第三方维护操作权限")
    now = dt.datetime.now(dt.timezone.utc).isoformat()
    name = user["name"]
    detail = {}
    if action == "external_create":
        from .maintenance import select_equipment
        equipment_id,equipment = select_equipment(db,data)
        remind_on = calendar_value(data.get("remind_on"))
        oid = db.execute("""INSERT INTO external_maintenance(equipment_id,equipment,remind_on,status,created_by,created)
            VALUES(?,?,?,'planned',?,?)""",(equipment_id,equipment,remind_on,name,now)).lastrowid
        detail.update(equipment=equipment,remind_on=remind_on)
    else:
        oid = core.number(data.get("id"),"工单",minimum=1)
        if action == "external_book":
            appointment = calendar_value(data.get("appointment"),appointment=True)
            existing = db.execute("SELECT appointment FROM external_maintenance WHERE id=?",(oid,)).fetchone()
            previous = existing["appointment"] if existing else None
            expected = data.get("previous_appointment")
            result = db.execute("""UPDATE external_maintenance SET status='booked',appointment=?,booked_by=?,booked=?
                WHERE id=? AND status IN ('planned','booked') AND visitor_recorder IS NULL AND appointment IS ?""",
                (appointment,name,now,oid,expected))
            detail.update(appointment=appointment,previous_appointment=previous)
        elif action == "external_visit":
            result = db.execute("""UPDATE external_maintenance SET status='review',visitor_recorder=?,visited_by=?,visited=?
                WHERE id=? AND status='booked'""",(user["id"],name,now,oid))
        else:
            if data.get("report_received") != "yes":
                raise core.RuleError("请先确认已收到第三方检查报告")
            result = db.execute("""UPDATE external_maintenance SET status='closed',report_received=1,verified_by=?,verified=?
                WHERE id=? AND status='review' AND visitor_recorder<>?""",(name,now,oid,user["id"]))
        if not result.rowcount:
            raise core.RuleError("工单状态或预约已更新，请刷新；到场登记和最终验收须由不同人员操作")
    core.audit(db,user["id"],action,{"id":oid,**detail})
    return {"ok":True,"id":oid}
