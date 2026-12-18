"""Repair work orders and their two-stage sign-off."""
import datetime as dt
from . import service_history, service_photos
from . import core

ACCESS = {"create": "repair_create_access", "repair": "repair_work_access", "verify": "repair_verify_access"}


def initialize(db):
    columns = {r["name"] for r in db.execute("PRAGMA table_info(users)")}
    for column in ACCESS.values():
        if column not in columns:
            db.execute(f"ALTER TABLE users ADD COLUMN {column} INTEGER NOT NULL DEFAULT 0 CHECK({column} IN (0,1))")
    db.execute("""CREATE TABLE IF NOT EXISTS repairs (
        id INTEGER PRIMARY KEY, equipment TEXT NOT NULL, location TEXT NOT NULL, issue TEXT NOT NULL,
        creator INTEGER NOT NULL REFERENCES users(id), created_by TEXT NOT NULL, created TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('open','review','closed')),
        worker INTEGER REFERENCES users(id), repaired_by TEXT, repaired TEXT,
        work TEXT, cause TEXT, prevention TEXT,
        verifier INTEGER REFERENCES users(id), verified_by TEXT, verified TEXT)""")
    if "equipment_id" not in {r["name"] for r in db.execute("PRAGMA table_info(repairs)")}:
        db.execute("ALTER TABLE repairs ADD COLUMN equipment_id INTEGER REFERENCES pm_equipment(id)")
    db.execute("CREATE INDEX IF NOT EXISTS repairs_status ON repairs(status)")


def permissions(db, user):
    if user["role"] == "manager":
        return dict.fromkeys(ACCESS, True)
    flags = db.execute("SELECT repair_create_access,repair_work_access,repair_verify_access FROM users WHERE id=? AND deleted=0",
                       (user["id"],)).fetchone()
    return {key: bool(user["role"] == "employee" and flags and flags[column]) for key, column in ACCESS.items()}


def pending_count(db,user,flags):
    return service_history.pending(db,"repair",user,flags)


def listing(db, user):
    rights = permissions(db, user)
    if not any(rights.values()):
        raise core.RuleError("没有维修工单权限")
    sql = service_history.assigned_records("repair")
    args = ()
    own_only = not (rights["repair"] or rights["verify"])
    if own_only:
        sql += " WHERE creator=?"
        args = (user["id"],)
    rows = [dict(r) for r in db.execute(sql + " ORDER BY id DESC", args)]
    return {"permissions": rights, "orders": service_history.attach(db, "repair", rows, own_repairs=own_only)}


def mutate(db, user, action, data):
    required = {"repair_create": "create", "repair_submit": "repair", "repair_verify": "verify"}.get(action)
    if not required or not permissions(db, user)[required]:
        raise core.RuleError("没有此维修操作权限")
    now = dt.datetime.now(dt.timezone.utc).isoformat()
    actor, name = user["id"], user["name"]
    if action == "repair_create":
        from .maintenance import select_equipment
        equipment_id,equipment = select_equipment(db,data)
        location = core.text(data.get("location"), "地点", 200)
        issue = core.text(data.get("issue"), "问题描述", 1500)
        photo = service_history.decode_photo(data.get("photo"))
        order_id = db.execute("""INSERT INTO repairs(equipment_id,equipment,location,issue,creator,created_by,created,status)
            VALUES(?,?,?,?,?,?,?,'open')""", (equipment_id, equipment, location, issue, actor, name, now)).lastrowid
        if photo:
            event_id = db.execute("""INSERT INTO service_events(flow,record_id,kind,actor,actor_name,at,worker,note)
                VALUES('repair',?,'request',?,?,?,?,'')""", (order_id, actor, name, now, actor)).lastrowid
            service_photos.attach(db, event_id, *photo)
    else:
        order_id = core.number(data.get("id"), "维修工单", minimum=1)
        if action == "repair_submit":
            work, cause, prevention = (core.text(data.get(k), label, 1500) for k, label in
                                       (("work","维修内容"),("cause","原因分析"),("prevention","预防措施")))
            result = db.execute("""UPDATE repairs SET worker=?,repaired_by=?,repaired=?,work=?,cause=?,prevention=?,status='review'
                WHERE id=? AND status='open'""", (actor, name, now, work, cause, prevention, order_id))
        else:
            result = db.execute("""UPDATE repairs SET verifier=?,verified_by=?,verified=?,status='closed'
                WHERE id=? AND status='review' AND worker<>?""", (actor, name, now, order_id, actor))
        if not result.rowcount:
            raise core.RuleError("请核对工单状态，维修须由另一位获授权的人员验收")
    core.audit(db, actor, action, {"order_id": order_id})
    return {"ok": True, "id": order_id}
