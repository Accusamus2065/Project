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
    columns = {r["name"] for r in db.execute("PRAGMA table_info(service_events)")}
    if "deadline" not in columns:
        db.execute("ALTER TABLE service_events ADD COLUMN deadline TEXT")
    if "timeliness" not in columns:
        db.execute("ALTER TABLE service_events ADD COLUMN timeliness TEXT CHECK(timeliness IN ('on_time','late'))")
    db.execute("CREATE INDEX IF NOT EXISTS service_events_record ON service_events(flow,record_id,id)")
    db.execute("""CREATE TABLE IF NOT EXISTS service_transfers(
        event_id INTEGER PRIMARY KEY REFERENCES service_events(id),
        transfer_role TEXT NOT NULL CHECK(transfer_role IN ('work','review')),
        from_id INTEGER NOT NULL REFERENCES users(id), from_name TEXT NOT NULL,
        to_id INTEGER NOT NULL REFERENCES users(id), to_name TEXT NOT NULL)""")
    db.execute("""CREATE TABLE IF NOT EXISTS service_photos(event_id INTEGER PRIMARY KEY REFERENCES service_events(id),
        mime TEXT NOT NULL, image BLOB NOT NULL)""")
    service_photos.initialize(db)


def assigned_records(flow):
    """Read current assignments without changing the last person's work or signature."""
    table, worker, *_ = FLOWS[flow]
    return f"""SELECT r.*,
        coalesce((SELECT t.to_id FROM service_events e JOIN service_transfers t ON t.event_id=e.id
            WHERE e.flow='{flow}' AND e.record_id=r.id AND t.transfer_role='work'
            ORDER BY e.id DESC LIMIT 1), r.{worker}) AS work_owner,
        (SELECT coalesce(t.to_id,e.actor) FROM service_events e LEFT JOIN service_transfers t ON t.event_id=e.id
            WHERE e.flow='{flow}' AND e.record_id=r.id AND (e.kind='reject' OR t.transfer_role='review')
            ORDER BY e.id DESC LIMIT 1) AS review_owner
        FROM {table} r"""


def number_annual_orders(flow, records, visible):
    """Rank within a service and Toronto year, without changing stored IDs or list order."""
    zone = ZoneInfo("America/Toronto")
    pending_field = {"repair": "created", "pm": "due", "external": "remind_on"}[flow]
    groups = {}
    for record in records:
        verified = record["verified"] if record["status"] == "closed" else None
        stamp = verified or record[pending_field]
        if not stamp:
            continue
        instant = dt.datetime.fromisoformat(stamp)
        if instant.tzinfo is None:
            instant = instant.replace(tzinfo=zone)
        year = str(instant.astimezone(zone).year)
        groups.setdefault(year, []).append((not verified, instant.astimezone(dt.timezone.utc), record["id"]))
    for year, group in groups.items():
        for number, (provisional, _, key) in enumerate(sorted(group), 1):
            if key in visible:
                visible[key].update(annual_year=year, annual_number=number, provisional=provisional)


def attach(db, flow, rows, *, own_repairs=False):
    by_id = {r["id"]: r for r in rows}
    # A requester sees only their own orders, but the printed numbers must match the manager's.
    records = db.execute("SELECT id,status,verified,created FROM repairs") if own_repairs else rows
    number_annual_orders(flow, records, by_id)
    for r in rows:
        r["history"] = []
    for event in db.execute("""SELECT e.*,coalesce(l.event_id,p.event_id) AS photo_id,
            t.transfer_role,t.from_id,t.from_name,t.to_id,t.to_name FROM service_events e
            LEFT JOIN service_transfers t ON t.event_id=e.id
            LEFT JOIN service_photo_links l ON l.event_id=e.id
            LEFT JOIN service_photos p ON p.event_id=e.id WHERE flow=? ORDER BY e.id""",(flow,)):
        r = by_id.get(event["record_id"])
        if r is not None:
            r["history"].append(dict(event))
    if flow == "pm":
        from . import maintenance
        for task in rows:
            history = task["history"]
            last_return = next((event for event in reversed(history) if event["kind"] == "reject"), None)
            task["submission_deadline"] = maintenance.submission_deadline(task, last_return) if task["status"] == "open" else None
            # The original plan week and timestamp are available even on older first submissions.
            if history and history[0]["kind"] == "submit" and history[0]["timeliness"] is None:
                first = history[0]
                first["deadline"] = maintenance.submission_deadline(task, None)
                try:
                    stamp = dt.datetime.fromisoformat(first["at"])
                except (TypeError, ValueError):
                    continue
                if stamp.tzinfo is not None:
                    submitted = stamp.astimezone(ZoneInfo("America/Toronto")).date().isoformat()
                    first["timeliness"] = "late" if submitted > first["deadline"] else "on_time"
    return rows


def pending(db,flow,user,flags):
    _, worker, _, _, open_state, _ = FLOWS[flow]
    work_state = "r.status=:state" if flow!="external" else "(r.status=:state OR (r.status='planned' AND r.remind_on<=:today))"
    sql = f"""SELECT count(*) FROM ({assigned_records(flow)}) r WHERE
        (:work AND {work_state} AND (r.work_owner IS NULL OR r.work_owner=:actor))
        OR (:verify AND r.status='review' AND r.{worker}<>:actor AND NOT EXISTS(
            SELECT 1 FROM service_events e WHERE e.flow=:flow AND e.record_id=r.id
            AND e.kind='submit' AND e.actor=:actor) AND (r.review_owner IS NULL OR r.review_owner=:actor))"""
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


def transfer_options(db, user, flow, rid):
    from . import repairs
    core.manager(user)
    if not isinstance(flow, str) or flow not in FLOWS:
        raise core.RuleError("请选择有效的维护业务")
    rid = core.number(rid, "记录", minimum=1)
    if not db.in_transaction:
        db.execute("BEGIN")
    row = db.execute(assigned_records(flow)+" WHERE r.id=?", (rid,)).fetchone()
    _, worker, _, _, open_state, _ = FLOWS[flow]
    if not row or row["review_owner"] is None or row["status"] not in (open_state, "review"):
        raise core.RuleError("仅可转交待返工或待复验的记录")
    role = "review" if row["status"] == "review" else "work"
    owner = row[role+"_owner"]
    permission = repairs.ACCESS["verify" if role == "review" else "repair"]
    sql = f"""SELECT id,name FROM users WHERE deleted=0 AND id<>?
        AND (role='manager' OR (role='employee' AND {permission}=1))"""
    args = [owner]
    if role == "review":
        sql += """ AND id<>? AND NOT EXISTS(SELECT 1 FROM service_events e
            WHERE e.flow=? AND e.record_id=? AND e.kind='submit' AND e.actor=users.id)"""
        args.extend([row[worker], flow, rid])
    else:
        sql += " AND id<>?"
        args.append(row["review_owner"])
    candidates = [dict(person) for person in db.execute(sql+" ORDER BY name,id", args)]
    name = db.execute("SELECT name FROM users WHERE id=?", (owner,)).fetchone()[0]
    revision = db.execute("SELECT max(id) FROM service_events WHERE flow=? AND record_id=?", (flow,rid)).fetchone()[0]
    return {"role":role,"from_id":owner,"from_name":name,"candidates":candidates,"revision":revision}


def transfer(db, user, data):
    if not db.in_transaction:
        db.execute("BEGIN IMMEDIATE")
    flow = data.get("flow")
    options = transfer_options(db, user, flow, data.get("id"))
    if str(options["revision"]) != str(data.get("revision")):
        raise core.RuleError("此记录已有新的操作，请刷新")
    rid = core.number(data.get("id"), "记录", minimum=1)
    to_id = core.number(data.get("to_id"), "接手人", minimum=1)
    target = next((p for p in options["candidates"] if p["id"] == to_id), None)
    if not target:
        raise core.RuleError("请选择具有对应权限且符合独立验收要求的接手人")
    reason = core.text(data.get("reason"), "转交原因", 1500)
    now = dt.datetime.now(dt.timezone.utc).isoformat()
    table, worker, *_ = FLOWS[flow]
    event_id = db.execute(f"""INSERT INTO service_events(flow,record_id,kind,actor,actor_name,at,worker,note)
        SELECT ?,id,'transfer',?,?,?,{worker},? FROM {table} WHERE id=?""",
        (flow,user["id"],user["name"],now,reason,rid)).lastrowid
    detail = {"id":rid,"flow":flow,"transfer_role":options["role"],"reason":reason,
              "from_id":options["from_id"],"from_name":options["from_name"],"to_id":to_id,"to_name":target["name"]}
    db.execute("""INSERT INTO service_transfers(event_id,transfer_role,from_id,from_name,to_id,to_name)
        VALUES(:event_id,:transfer_role,:from_id,:from_name,:to_id,:to_name)""", {"event_id":event_id,**detail})
    core.audit(db, user["id"], "service_transfer", detail)
    return {"ok":True,"id":rid}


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
    row = db.execute(assigned_records(flow)+" WHERE r.id=?",(rid,)).fetchone()
    if not row or row["status"] != (open_state if kind=="submit" else "review"):
        raise core.RuleError("记录状态已更新，请刷新")
    worker = row[worker_key]
    last = db.execute("SELECT max(id) FROM service_events WHERE flow=? AND record_id=?",(flow,rid)).fetchone()[0] or 0
    if "revision" in data and str(last)!=str(data["revision"]):
        raise core.RuleError("此记录已有新的操作，请刷新")
    last_return = db.execute("""SELECT actor,deadline FROM service_events WHERE flow=? AND record_id=?
        AND kind='reject' ORDER BY id DESC LIMIT 1""",(flow,rid)).fetchone()
    if kind=="submit" and row["work_owner"] and row["work_owner"]!=user["id"]:
        raise core.RuleError("请由当前负责的执行人提交返工")
    if kind!="submit":
        performed = db.execute("""SELECT 1 FROM service_events WHERE flow=? AND record_id=?
            AND kind='submit' AND actor=? LIMIT 1""",(flow,rid,user["id"])).fetchone()
        if performed or worker==user["id"] or (row["review_owner"] and row["review_owner"]!=user["id"]):
            raise core.RuleError("请由负责此记录的独立检查人验收")
    delay = ""
    deadline = timeliness = None
    if flow == "pm" and kind == "reject":
        deadline = maintenance.rework_deadline(data, core.business_today())
    if flow == "pm" and kind == "submit":
        deadline = maintenance.submission_deadline(row, last_return)
        if deadline is not None:
            timeliness = "late" if core.business_today().isoformat() > deadline else "on_time"
            if timeliness == "late":
                key, label = ("rework_delay_reason", "返工延迟原因") if last_return else ("delay_reason", "首次提交延迟原因")
                delay = core.text(data.get(key), label, 1500)
    photo = decode_photo(data.get("photo"))
    now = dt.datetime.now(dt.timezone.utc).isoformat()
    def append(event,actor,name,when,notes,delay_reason="",deadline=None,timeliness=None):
        return db.execute("""INSERT INTO service_events(flow,record_id,kind,actor,actor_name,at,worker,note,delay_reason,deadline,timeliness)
            VALUES(?,?,?,?,?,?,?,?,?,?,?)""",(flow,rid,event,actor,name,when,worker,notes,delay_reason,deadline,timeliness)).lastrowid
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
    event_id = append(kind,user["id"],user["name"],now,note,delay,deadline,timeliness)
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
