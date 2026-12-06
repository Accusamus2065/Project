"""Preventive maintenance schedules and dated, independently verified task records."""
import calendar
import datetime as dt

from . import service_history
from . import core, repairs


def initialize(db):
    db.execute("""CREATE TABLE IF NOT EXISTS pm_equipment (
        id INTEGER PRIMARY KEY, category TEXT NOT NULL, name TEXT NOT NULL, model TEXT NOT NULL,
        description TEXT NOT NULL, retired INTEGER NOT NULL DEFAULT 0)""")
    db.execute("""CREATE TABLE IF NOT EXISTS pm_plans (
        id INTEGER PRIMARY KEY, equipment_id INTEGER NOT NULL REFERENCES pm_equipment(id),
        content TEXT NOT NULL, next_due TEXT NOT NULL, unit TEXT NOT NULL, interval INTEGER NOT NULL,
        anchor INTEGER NOT NULL)""")
    db.execute("""CREATE TABLE IF NOT EXISTS pm_tasks (
        id INTEGER PRIMARY KEY, plan_id INTEGER NOT NULL REFERENCES pm_plans(id),
        due TEXT NOT NULL, equipment TEXT NOT NULL, category TEXT NOT NULL, model TEXT NOT NULL,
        description TEXT NOT NULL, content TEXT NOT NULL, unit TEXT NOT NULL, interval INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'open', worker INTEGER REFERENCES users(id), worked_by TEXT, worked TEXT,
        work_note TEXT, verifier INTEGER REFERENCES users(id), verified_by TEXT, verified TEXT,
        frequency TEXT, verify_note TEXT, UNIQUE(plan_id,due))""")
    db.execute("CREATE TABLE IF NOT EXISTS pm_adjustments(plan_id INTEGER PRIMARY KEY REFERENCES pm_plans(id))")
    db.execute("CREATE INDEX IF NOT EXISTS pm_next_due ON pm_plans(next_due)")
    db.execute("CREATE INDEX IF NOT EXISTS pm_task_status ON pm_tasks(status)")


def equipment_catalog(db,user):
    if not any(repairs.permissions(db,user).values()):
        raise core.RuleError("没有设备查看权限")
    scope = "" if user["role"]=="manager" else " WHERE retired=0"
    return [dict(r) for r in db.execute("SELECT * FROM pm_equipment"+scope+" ORDER BY category,name,model,id")]


def select_equipment(db,data):
    if "equipment_id" in data:
        key = core.number(data["equipment_id"],"设备",minimum=1)
        row = db.execute("SELECT id,name FROM pm_equipment WHERE id=? AND retired=0",(key,)).fetchone()
        if row:
            return row
    else:
        # Older clients posted a name. Resolve it only when it identifies one active device.
        name = core.text(data.get("equipment"),"设备名称",120)
        matches = db.execute("SELECT id,name FROM pm_equipment WHERE name=? AND retired=0 LIMIT 2",(name,)).fetchall()
        if len(matches)==1:
            return matches[0]
    raise core.RuleError("请从设备档案中选择一台在用设备")


def rights_for(user, flags):
    return {"manage": user["role"] == "manager", "work": flags["repair"], "verify": flags["verify"]}


def following(day, unit, interval, anchor):
    if unit == "months":
        year, month = divmod(day.year * 12 + day.month - 1 + interval, 12)
        return day.replace(year=year, month=month+1, day=min(anchor,calendar.monthrange(year,month+1)[1]))
    return day + dt.timedelta(days=interval * (7 if unit == "weeks" else 1))


_DUE = """SELECT p.*,e.name,e.category,e.model,e.description FROM pm_plans p
    JOIN pm_equipment e ON e.id=p.equipment_id WHERE e.retired=0 AND p.next_due<=?"""


def week_end(day):
    return day + dt.timedelta(days=6-day.weekday())


def submission_deadline(task, last_return):
    if last_return is not None:
        # Older returns had no agreed deadline.
        return last_return["deadline"]
    return week_end(dt.date.fromisoformat(task["due"])).isoformat()


def rework_deadline(data, today):
    if "rework_due" not in data:
        # Clients predating the date picker receive the same default as the form.
        return (today + dt.timedelta(days=7)).isoformat()
    value = data["rework_due"]
    try:
        day = dt.date.fromisoformat(value)
        if day.isoformat() != value:
            raise ValueError
    except (TypeError, ValueError):
        raise core.RuleError("请选择有效的返工截止日期")
    if day < today:
        raise core.RuleError("返工截止日期不能早于退回当天")
    return value


def synchronize(db):
    today = week_end(core.business_today())
    args = (today.isoformat(),)
    if not db.execute(_DUE + " LIMIT 1",args).fetchone():
        return
    if not db.in_transaction:
        db.execute("BEGIN IMMEDIATE")
    for plan in db.execute(_DUE,args).fetchall():
        due = dt.date.fromisoformat(plan["next_due"])
        while due <= today:
            db.execute("""INSERT INTO pm_tasks(plan_id,due,equipment,category,model,description,content,unit,interval)
                VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(plan_id,due) DO NOTHING""",
                (plan["id"],due.isoformat(),plan["name"],plan["category"],plan["model"],plan["description"],
                 plan["content"],plan["unit"],plan["interval"]))
            due = following(due,plan["unit"],plan["interval"],plan["anchor"])
        db.execute("UPDATE pm_plans SET next_due=? WHERE id=?", (due.isoformat(),plan["id"]))


def forecast(db,start,end):
    result = []
    for plan in db.execute(_DUE,(end.isoformat(),)):
        due = dt.date.fromisoformat(plan["next_due"])
        while due <= end:
            if due >= start:
                result.append({"due":due.isoformat(),"equipment":plan["name"],"category":plan["category"],
                               "content":plan["content"],"plan_id":plan["id"]})
            due = following(due,plan["unit"],plan["interval"],plan["anchor"])
    return sorted(result,key=lambda r:(r["due"],r["equipment"],r["plan_id"]))


def pending_count(db,user,flags):
    return service_history.pending(db,"pm",user,flags)


def listing(db,user):
    rights = rights_for(user,repairs.permissions(db,user))
    if not any(rights.values()):
        raise core.RuleError("没有维护权限")
    synchronize(db)
    def rows(sql):
        return [dict(r) for r in db.execute(sql)]
    return {"equipment":rows("SELECT * FROM pm_equipment ORDER BY retired,category,name,id"),
            "plans":rows("""SELECT p.*,a.plan_id IS NOT NULL AS needs_adjustment FROM pm_plans p
                LEFT JOIN pm_adjustments a ON a.plan_id=p.id ORDER BY next_due,p.id"""),
            "tasks":service_history.attach(db,"pm",rows(service_history.assigned_records("pm")+" ORDER BY due DESC,id DESC")),
            "week_end":week_end(core.business_today()).isoformat(),
            "upcoming":forecast(db, week_end(core.business_today())+dt.timedelta(days=1),week_end(core.business_today())+dt.timedelta(days=7)) if core.business_today().weekday()>=4 else [],
            "today":core.business_today().isoformat(),"permissions":rights}


def optional(data,key,label,limit=1500):
    value = data.get(key,"")
    return "" if value == "" else core.text(value,label,limit)


def mutate(db,user,action,data):
    required = {"pm_equipment":"manage","pm_retire":"manage","pm_restore":"manage","pm_plan":"manage",
                "pm_complete":"work","pm_verify":"verify"}.get(action)
    if not required or not rights_for(user,repairs.permissions(db,user))[required]:
        raise core.RuleError("没有此维护操作权限")
    synchronize(db)  # Freeze all due occurrences before changing a schedule or retiring its asset.
    key = core.number(data["id"],"编号",minimum=1) if "id" in data else None
    now = dt.datetime.now(dt.timezone.utc).isoformat()
    if action == "pm_equipment":
        values = (core.text(data.get("category"),"类别"),core.text(data.get("name"),"设备名称"),
                  optional(data,"model","型号",120),optional(data,"description","用途"))
        if key:
            if not db.execute("UPDATE pm_equipment SET category=?,name=?,model=?,description=? WHERE id=? AND retired=0",
                              (*values,key)).rowcount:
                raise core.RuleError("设备已停用或不存在")
        else:
            key = db.execute("INSERT INTO pm_equipment(category,name,model,description) VALUES(?,?,?,?)",values).lastrowid
    elif action == "pm_restore":
        if not db.execute("UPDATE pm_equipment SET retired=0 WHERE id=? AND retired=1",(key,)).rowcount:
            raise core.RuleError("请选择已停用设备")
        today = core.business_today()
        for plan in db.execute("SELECT * FROM pm_plans WHERE equipment_id=?",(key,)).fetchall():
            due = dt.date.fromisoformat(plan["next_due"])
            while due < today:
                due = following(due,plan["unit"],plan["interval"],plan["anchor"])
            db.execute("UPDATE pm_plans SET next_due=? WHERE id=?",(due.isoformat(),plan["id"]))
        synchronize(db)
    elif action == "pm_retire":
        if not db.execute("UPDATE pm_equipment SET retired=1 WHERE id=? AND retired=0",(key,)).rowcount:
            raise core.RuleError("设备已停用或不存在")
    elif action == "pm_plan":
        equipment = core.number(data.get("equipment_id"),"设备",minimum=1)
        if not db.execute("SELECT 1 FROM pm_equipment WHERE id=? AND retired=0",(equipment,)).fetchone():
            raise core.RuleError("请选用在用设备")
        content = core.text(data.get("content"),"维护内容",1500)
        interval = core.number(data.get("interval"),"周期",minimum=1,maximum=365)
        unit = data.get("unit")
        try:
            due = dt.date.fromisoformat(data.get("next_due"))
            if due.isoformat() != data["next_due"] or not 2000 <= due.year <= 2199:
                raise ValueError
        except (ValueError,TypeError):
            raise core.RuleError("请选择有效的计划日期")
        if unit not in ("days","weeks","months"):
            raise core.RuleError("请选择有效的维护周期")
        values = (content,due.isoformat(),unit,interval,due.day)
        if key:
            last = db.execute("SELECT max(due) FROM pm_tasks WHERE plan_id=?",(key,)).fetchone()[0]
            if last and due.isoformat() <= last:
                raise core.RuleError("新的计划日期必须晚于已生成任务的日期")
            if not db.execute("""UPDATE pm_plans SET content=?,next_due=?,unit=?,interval=?,
                    anchor=CASE WHEN next_due=? AND unit='months' AND ?='months' THEN anchor ELSE ? END
                    WHERE id=? AND equipment_id=?""",(*values[:4],due.isoformat(),unit,due.day,key,equipment)).rowcount:
                raise core.RuleError("计划不存在或设备不匹配")
            db.execute("DELETE FROM pm_adjustments WHERE plan_id=?",(key,))
        else:
            key = db.execute("""INSERT INTO pm_plans(content,next_due,unit,interval,anchor,equipment_id)
                VALUES(?,?,?,?,?,?)""",(*values,equipment)).lastrowid
        synchronize(db)
    elif action == "pm_complete":
        result = db.execute("""UPDATE pm_tasks SET status='review',worker=?,worked_by=?,worked=?,work_note=?
            WHERE id=? AND status='open'""",(user["id"],user["name"],now,optional(data,"note","完成备注"),key))
        if not result.rowcount:
            raise core.RuleError("任务状态已更新，请刷新")
    elif action == "pm_verify":
        frequency = data.get("frequency")
        if frequency not in ("ok","adjust"):
            raise core.RuleError("请选择维护频率是否需要调整")
        result = db.execute("""UPDATE pm_tasks SET status='closed',verifier=?,verified_by=?,verified=?,frequency=?,verify_note=?
            WHERE id=? AND status='review' AND worker<>?""",
            (user["id"],user["name"],now,frequency,optional(data,"note","验收备注"),key,user["id"]))
        if not result.rowcount:
            raise core.RuleError("请由另一位获授权人员验收已完成的任务")
        if frequency == "adjust":
            db.execute("INSERT OR IGNORE INTO pm_adjustments SELECT plan_id FROM pm_tasks WHERE id=?",(key,))
    core.audit(db,user["id"],action,{"id":key})
    return {"ok":True,"id":key}
