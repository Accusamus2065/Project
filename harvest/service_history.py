"""Work submissions and independent maintenance inspections, recorded in the action transaction."""
import base64
import binascii
from zoneinfo import ZoneInfo
import datetime as dt
from . import core, service_photos

# Previous work states are also used for returned tasks so existing databases keep their constraints.
FLOWS = {
    "repair": ("repairs", "worker", "repaired_by", "repaired", "open", "repair_submit"),
    "pm": ("pm_tasks", "worker", "worked_by", "worked", "open", "pm_complete"),
    "external": ("external_maintenance", "visitor_recorder", "visited_by", "visited", "booked", "external_visit"),
}
ACTIONS = {action: (flow, kind) for flow, spec in FLOWS.items()
           for action, kind in [(spec[-1], "submit"), (flow+"_verify", "pass"), (flow+"_reject", "reject")]}
PHOTO_LIMIT = service_photos.LIMIT


def initialize(db):
    db.execute("""CREATE TABLE IF NOT EXISTS service_events(
        id INTEGER PRIMARY KEY, flow TEXT NOT NULL, record_id INTEGER NOT NULL, kind TEXT NOT NULL,
        actor INTEGER REFERENCES users(id), actor_name TEXT NOT NULL, at TEXT NOT NULL,
        worker INTEGER NOT NULL REFERENCES users(id), note TEXT NOT NULL, delay_reason TEXT NOT NULL DEFAULT '')""")
    db.execute("CREATE INDEX IF NOT EXISTS service_events_record ON service_events(flow,record_id,id)")
    db.execute("""CREATE TABLE IF NOT EXISTS service_photos(event_id INTEGER PRIMARY KEY REFERENCES service_events(id),
        mime TEXT NOT NULL, image BLOB NOT NULL)""")
    service_photos.initialize(db)


def attach(db, flow, rows):
    by_id = {r["id"]: r for r in rows}
    for r in rows:
        r.update(history=[], review_owner=None)
    for event in db.execute("""SELECT e.*,coalesce(l.event_id,p.event_id) AS photo_id FROM service_events e
            LEFT JOIN service_photo_links l ON l.event_id=e.id
            LEFT JOIN service_photos p ON p.event_id=e.id WHERE flow=? ORDER BY e.id""",(flow,)):
        r = by_id.get(event["record_id"])
        if r is not None:
            r["history"].append(dict(event))
            if event["kind"] == "reject":
                r["review_owner"] = event["actor"]
    return rows


def pending(db,flow,user,flags):
    table, worker, _, _, open_state, _ = FLOWS[flow]
    work_state = "r.status=:state" if flow!="external" else "(r.status=:state OR (r.status='planned' AND r.remind_on<=:today))"
    sql = f"""SELECT count(*) FROM {table} r WHERE
        (:work AND {work_state} AND (r.{worker} IS NULL OR r.{worker}=:actor))
        OR (:verify AND r.status='review' AND r.{worker}<>:actor AND NOT EXISTS(
            SELECT 1 FROM service_events e WHERE e.flow=:flow AND e.record_id=r.id
            AND e.kind='reject' AND e.actor<>:actor))"""
    return db.execute(sql,dict(work=flags["repair"],verify=flags["verify"],actor=user["id"],
                               state=open_state,flow=flow,today=core.business_today().isoformat())).fetchone()[0]


def decode_photo(value):
    if not value:
        return None
    if not isinstance(value, str):
        raise core.RuleError("照片数据无效")
    if len(value) > ((PHOTO_LIMIT + 2) // 3) * 4:
        raise core.RuleError("照片不能超过 2 MB")
    try:
        raw = base64.b64decode(value, validate=True)
    except (ValueError, TypeError, binascii.Error):
        raise core.RuleError("照片数据无效")
    if len(raw) > PHOTO_LIMIT:
        raise core.RuleError("照片不能超过 2 MB")
    if raw.startswith(b"\xff\xd8\xff") and raw.endswith(b"\xff\xd9"):
        return "image/jpeg", raw
    if raw.startswith(b"\x89PNG\r\n\x1a\n") and raw.endswith(b"IEND\xaeB`\x82"):
        return "image/png", raw
    raise core.RuleError("请选择 JPG 或 PNG 照片")


def work_note(flow,row):
    if flow == "repair":
        return "\n".join(f"{label}：{row[key]}" for key,label in
                         [("work","维修内容"),("cause","原因分析"),("prevention","预防措施")])
    return (row["work_note"] or "") if flow == "pm" else ""


def transition(db,user,action,data):
    from . import repairs, maintenance, external_maintenance
    flow, kind = ACTIONS[action]
    table, worker_key, name_key, time_key, open_state, _ = FLOWS[flow]
    rights = repairs.permissions(db,user)
    if not rights["repair" if kind=="submit" else "verify"]:
        raise core.RuleError("没有此操作权限")
    rid = core.number(data.get("id"),"记录",minimum=1)
    if not db.in_transaction:
        db.execute("BEGIN IMMEDIATE")
    row = db.execute(f"SELECT * FROM {table} WHERE id=?",(rid,)).fetchone()
    if not row or row["status"] != (open_state if kind=="submit" else "review"):
        raise core.RuleError("记录状态已更新，请刷新")
    worker = row[worker_key]
    last = db.execute("SELECT max(id) FROM service_events WHERE flow=? AND record_id=?",(flow,rid)).fetchone()[0] or 0
    if "revision" in data and str(last)!=str(data["revision"]):
        raise core.RuleError("此记录已有新的操作，请刷新")
    reviewer = db.execute("""SELECT actor FROM service_events WHERE flow=? AND record_id=?
        AND kind='reject' ORDER BY id DESC LIMIT 1""",(flow,rid)).fetchone()
    if kind=="submit" and worker and worker!=user["id"]:
        raise core.RuleError("请由原执行人提交返工")
    if kind!="submit" and (worker==user["id"] or (reviewer and reviewer[0]!=user["id"])):
        raise core.RuleError("请由负责此记录的独立检查人验收")
    delay = ""
    if flow=="pm" and kind=="submit" and core.business_today()>maintenance.week_end(dt.date.fromisoformat(row["due"])):
        delay = core.text(data.get("delay_reason"),"延迟原因",1500)
    photo = decode_photo(data.get("photo"))
    now = dt.datetime.now(dt.timezone.utc).isoformat()
    def append(event,actor,name,when,notes,delay_reason=""):
        return db.execute("""INSERT INTO service_events(flow,record_id,kind,actor,actor_name,at,worker,note,delay_reason)
            VALUES(?,?,?,?,?,?,?,?,?)""",(flow,rid,event,actor,name,when,worker,notes,delay_reason)).lastrowid
    if kind=="reject":
        note = core.text(data.get("reason"),"退回原因",1500)
        db.execute(f"UPDATE {table} SET status=? WHERE id=?",(open_state,rid))
        core.audit(db,user["id"],action,{"id":rid})
    else:
        handler = {"repair":repairs,"pm":maintenance,"external":external_maintenance}[flow]
        note = maintenance.optional(data,"note","备注")
        handler.mutate(db,user,action,data)
    if kind!="submit" and not last:
        append("submit",worker,row[name_key],row[time_key],work_note(flow,row))
    if kind=="submit":
        worker = user["id"]
        if flow=="repair":
            note = work_note(flow,data)
    if kind=="pass" and flow=="pm":
        note = ("频率合理" if data["frequency"]=="ok" else "频率需调整") + (" · "+note if note else "")
    event_id = append(kind,user["id"],user["name"],now,note,delay)
    if photo:
        service_photos.attach(db,event_id,*photo)
    return {"ok":True,"id":rid}


def photo(db,user,event_id):
    from . import repairs
    rights = repairs.permissions(db,user)
    row = db.execute("""SELECT e.flow,e.record_id,coalesce(o.mime,p.mime) AS mime,p.image,o.digest
        FROM service_events e LEFT JOIN service_photos p ON p.event_id=e.id
        LEFT JOIN service_photo_links l ON l.event_id=e.id LEFT JOIN service_photo_objects o ON o.digest=l.digest
        WHERE e.id=? AND (p.event_id IS NOT NULL OR l.event_id IS NOT NULL)""",(event_id,)).fetchone()
    if row and (rights["repair"] or rights["verify"] or
                (rights["create"] and row["flow"]=="repair" and db.execute(
                    "SELECT 1 FROM repairs WHERE id=? AND creator=?",(row["record_id"],user["id"])).fetchone())):
        if row["digest"]:
            return service_photos.Store(service_photos.database_path(db)).read(row["digest"]),row["mime"]
        return row["image"],row["mime"]
    raise core.RuleError("照片不可用")


def rates(db, user, year):
    if user["role"] != "manager":
        raise core.RuleError("仅主管可查看验收统计")
    toronto = ZoneInfo("America/Toronto")
    start, end = (dt.datetime(y, 1, 1, tzinfo=toronto).astimezone(dt.timezone.utc).isoformat()
                  for y in (year, year + 1))
    # A pass closes the record. Look back across years for returns on that same record.
    rows = db.execute("""
        WITH decisions AS (
            SELECT e.worker, e.flow, e.kind,
                   e.kind='pass' AND EXISTS (
                       SELECT 1 FROM service_events prior
                       WHERE prior.flow=e.flow AND prior.record_id=e.record_id
                         AND prior.kind='reject' AND prior.id<e.id
                   ) AS completed_after_rework
            FROM service_events e
            WHERE e.kind IN ('pass','reject') AND e.at>=? AND e.at<?
        )
        SELECT u.id, u.name, d.flow, count(*) AS total, sum(d.kind='reject') AS rejected,
               sum(d.kind='pass') AS completed,
               sum(d.kind='pass') - sum(d.completed_after_rework) AS first_passed,
               sum(d.completed_after_rework) AS reworked
        FROM decisions d JOIN users u ON u.id=d.worker
        GROUP BY u.id, d.flow ORDER BY u.name, u.id, d.flow
    """, (start, end))
    return [dict(row) for row in rows]
