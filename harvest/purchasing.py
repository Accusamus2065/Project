"""Purchase requests, approvals and proof of purchase."""
import base64
import binascii
import datetime as dt
import hashlib
import os
from pathlib import Path
from . import core, backup

CATEGORIES = ('新增设备','维修维护','办公用品','生产用品','生活用品','礼品','清洁工具','其他杂项')
STATES = {'pending':'待审批','approved':'待采购','declined':'已驳回','closed':'已采购'}
LIMIT = 5_000_000
# Base64 uses four bytes per three file bytes. Allow space for the JSON fields.
CLOSE_BODY_LIMIT = 4 * ((LIMIT + 2) // 3) + 16_384


def initialize(db):
    db.execute("""CREATE TABLE IF NOT EXISTS purchase_access(
        user_id INTEGER PRIMARY KEY REFERENCES users(id), level TEXT NOT NULL)""")
    db.execute("""CREATE TABLE IF NOT EXISTS purchases(
        id INTEGER PRIMARY KEY, creator INTEGER NOT NULL REFERENCES users(id), created_by TEXT NOT NULL,
        created TEXT NOT NULL, item TEXT NOT NULL, requested INTEGER NOT NULL, specs TEXT NOT NULL,
        due TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', reviewer TEXT, reviewed TEXT,
        category TEXT, reason TEXT, bought INTEGER, cents INTEGER, buyer TEXT,
        recorder TEXT, closed TEXT, receipt TEXT, bytes INTEGER)""")
    db.execute("CREATE INDEX IF NOT EXISTS purchases_created ON purchases(created)")


def access(db, user):
    if user['role'] == 'manager':
        return 'manage'
    row = db.execute('SELECT level FROM purchase_access WHERE user_id=?',(user['id'],)).fetchone()
    return row[0] if row else 'none'


def require(db, user, manage=False):
    level = access(db, user)
    if level == 'none' or (manage and level != 'manage'):
        raise core.RuleError('此账号没有相应采购权限')
    return level


def listing(db, user):
    level = require(db, user)
    query = 'SELECT * FROM purchases'
    params = ()
    if level == 'apply':
        query += ' WHERE creator=?'
        params = (user['id'],)
    orders = [dict(r) for r in db.execute(query+' ORDER BY id DESC',params)]
    for order in orders:
        order['receipt'] = bool(order['receipt'])
    buyers = []
    if level == 'manage':
        buyers = [dict(row) for row in db.execute(
            "SELECT id,name,username FROM users WHERE deleted=0 ORDER BY name,username")]
    return dict(orders=orders, categories=CATEGORIES, level=level, buyers=buyers)


def receipt_store(db_path, key, payload=None):
    # Production attachments live outside the rotating database backup bucket.
    bucket = os.getenv('PURCHASE_R2_BUCKET')
    if bucket:
        if bucket == os.getenv('R2_BUCKET'):
            raise core.RuleError('凭证桶需独立于数据库备份桶')
        try:
            env = {k:os.getenv('PURCHASE_'+k) or os.environ[k] for k in backup.REQUIRED if k != 'R2_BUCKET'}
            client = backup.client_from_env(env)
            args = dict(Bucket=bucket, Key='receipts/'+key)
            if payload is not None:
                client.put_object(**args, Body=payload)
            else:
                with client.get_object(**args)['Body'] as stream:
                    return stream.read()
        except Exception as exc:
            raise core.RuleError('无法访问凭证存储，请检查连接后重试') from exc
    else:
        if os.getenv('RENDER') or os.getenv('R2_BUCKET'):
            raise core.RuleError('请先配置独立的私有凭证桶 PURCHASE_R2_BUCKET')
        folder = Path(str(db_path)+'.receipts')
        path = folder / key
        if payload is None:
            try:
                return path.read_bytes()
            except FileNotFoundError:
                raise core.RuleError('未找到凭证文件')
        folder.mkdir(exist_ok=True)
        tmp = path.with_suffix('.tmp')
        tmp.write_bytes(payload)
        tmp.replace(path)


def mutate(db,user,action,data):
    now = dt.datetime.now().isoformat(timespec='seconds')
    if action == 'purchase_access':
        core.manager(user)
        uid = core.number(data.get('user_id'),'员工',minimum=1)
        level = data.get('level')
        if level not in ('none','apply','manage') or not db.execute(
                "SELECT 1 FROM users WHERE id=? AND deleted=0 AND role='employee'",(uid,)).fetchone():
            raise core.RuleError('请选择有效的员工和权限')
        db.execute('INSERT OR REPLACE INTO purchase_access VALUES(?,?)',(uid,level))
        core.audit(db,user['id'],action,dict(user_id=uid,level=level))
        return {'ok':True}
    require(db,user,manage=action!='purchase_create')
    if action == 'purchase_create':
        try:
            due = dt.date.fromisoformat(data['due']).isoformat()
        except (ValueError,TypeError,KeyError):
            raise core.RuleError('请选择需要到货日期')
        specs = core.text(data['specs'],'物品说明',500) if data.get('specs') else ''
        item = core.text(data.get('item'),'物品名称')
        qty = core.number(data.get('requested'),'申请数量',minimum=1)
        oid = db.execute("""INSERT INTO purchases(creator,created_by,created,item,requested,specs,due)
            VALUES(?,?,?,?,?,?,?)""",(user['id'],user['name'],now,item,qty,specs,due)).lastrowid
    else:
        oid = core.number(data.get('id'),'采购单',minimum=1)
        order = db.execute('SELECT * FROM purchases WHERE id=?',(oid,)).fetchone()
        if not order or order['status'] != ('approved' if action=='purchase_close' else 'pending'):
            raise core.RuleError('采购单状态已变化，请刷新')
        if action in ('purchase_approve','purchase_decline'):
            approve = action == 'purchase_approve'
            category = data.get('category') if approve else None
            if approve and category not in CATEGORIES:
                raise core.RuleError('请选择采购类别')
            reason = core.text(data['reason'],'原因',500) if data.get('reason') else ''
            db.execute('UPDATE purchases SET status=?,category=?,reason=?,reviewer=?,reviewed=? WHERE id=?',
                       ('approved' if approve else 'declined',category,reason,user['name'],now,oid))
        elif action == 'purchase_close':
            qty = core.number(data.get('bought'),'实购数量',minimum=1)
            cents = core.number(data.get('amount'),'金额',scale=100,maximum=999999999)
            if 'buyer_id' in data:
                buyer_id = core.number(data['buyer_id'], '实际采购人', minimum=1)
                account = db.execute('SELECT name FROM users WHERE id=? AND deleted=0',(buyer_id,)).fetchone()
                if not account:
                    raise core.RuleError('该员工已停用，请刷新后重新选择')
                buyer = account['name']
            else:
                # Older clients send the name directly.
                buyer = core.text(data.get('buyer'),'实际采购人')
            try:
                payload = base64.b64decode(data.get('file',''),validate=True)
            except (ValueError,TypeError,binascii.Error):
                raise core.RuleError('凭证文件无效')
            ext = next((ext for sig,ext in [(b'%PDF-','pdf'),(b'\xff\xd8\xff','jpg'),(b'\x89PNG\r\n\x1a\n','png')]
                        if payload.startswith(sig)),None)
            if not ext or len(payload)>LIMIT:
                raise core.RuleError('请上传 5 MB 以内的 JPG、PNG 或 PDF 凭证')
            used = db.execute('SELECT coalesce(sum(bytes),0) FROM purchases').fetchone()[0]
            if used+len(payload)>1_000_000_000:
                raise core.RuleError('凭证已达 1 GB 保护上限')
            key = hashlib.sha256(payload).hexdigest()+'.'+ext
            receipt_store(db.execute('PRAGMA database_list').fetchone()[2],key,payload)
            db.execute("""UPDATE purchases SET status='closed',bought=?,cents=?,buyer=?,recorder=?,
                closed=?,receipt=?,bytes=? WHERE id=?""",(qty,cents,buyer,user['name'],now,key,len(payload),oid))
        else:
            raise core.RuleError('无效采购操作')
    core.audit(db,user['id'],action,dict(purchase_id=oid))
    return {'id':oid}


def report(db,month,start,end,partial):
    columns = ['采购单号','申请日期','申请人','物品','申请数量','规格说明','需要到货日期','状态','类别','审批人','审批日期','驳回原因','实际采购人','实购数量','实际金额','结单人','结单日期','凭证文件']
    rows = []
    for r in db.execute('SELECT * FROM purchases WHERE created>=? AND created<? ORDER BY id',
                        (start,(dt.date.fromisoformat(end)+dt.timedelta(days=1)).isoformat())):
        rows.append([r['id'],r['created'],r['created_by'],r['item'],r['requested'],r['specs'],r['due'],STATES[r['status']],
                     r['category'],r['reviewer'],r['reviewed'],r['reason'],r['buyer'],r['bought'],
                     '' if r['cents'] is None else f"{r['cents']/100:.2f}",r['recorder'],r['closed'],
                     f"purchase-{r['id']}."+r['receipt'].split('.')[-1] if r['receipt'] else ''])
    return dict(kind='purchases',title='采购明细',month=month,start=start,end=end,partial=partial,columns=columns,
                rows=[['' if v is None else v for v in row] for row in rows],note='按申请日期筛选，显示各单当前状态。原始凭证可在采购管理中下载。')
