"""Long-lived evidence objects. SQLite owns their event links and copy receipts."""
import hashlib
import os
import re
import tempfile
from contextlib import closing
from pathlib import Path

from . import backup, core

LIMIT = 2_000_000


class PhotoMissing(core.RuleError):
    """Storage confirmed that the requested object does not exist."""


class PhotoCorrupt(core.RuleError):
    """Object bytes failed their immutable digest or size limit."""


def initialize(db):
    db.execute("""CREATE TABLE IF NOT EXISTS service_photo_copy_target(
        id INTEGER PRIMARY KEY CHECK(id=1), destination TEXT NOT NULL)""")
    db.execute("""CREATE TABLE IF NOT EXISTS service_photo_objects(
        digest TEXT PRIMARY KEY, mime TEXT NOT NULL, size INTEGER NOT NULL,
        backed_up_at INTEGER, retry_after INTEGER NOT NULL DEFAULT 0)""")
    db.execute("""CREATE TABLE IF NOT EXISTS service_photo_links(
        event_id INTEGER PRIMARY KEY REFERENCES service_events(id),
        digest TEXT NOT NULL REFERENCES service_photo_objects(digest))""")
    db.execute("""CREATE INDEX IF NOT EXISTS service_photo_pending ON service_photo_objects(retry_after)
        WHERE backed_up_at IS NULL""")


def database_path(db):
    return db.execute("PRAGMA database_list").fetchone()[2]


def settings(env):
    primary = env.get('MAINTENANCE_R2_BUCKET')
    replica = env.get('MAINTENANCE_BACKUP_R2_BUCKET')
    if not any((primary, replica, env.get('RENDER'), env.get('R2_BUCKET'))):
        return 'local'
    reserved = (env.get('R2_BUCKET'), env.get('PURCHASE_R2_BUCKET'))
    if not primary or not replica or primary == replica or primary in reserved or replica in reserved:
        raise core.RuleError('请配置两个独立的维修照片私有桶，并与数据库备份桶和采购凭证桶分开。')
    return 'r2'


class Store:
    def __init__(self, database, replica=False, env=None):
        env = os.environ if env is None else env
        self.client = None
        if settings(env) == 'local':
            if not database or str(database) == ':memory:':
                raise core.RuleError('照片存储需要有文件路径的数据库。')
            suffix = '.maintenance-photo-backup' if replica else '.maintenance-photos'
            self.folder = Path(str(database) + suffix)
        else:
            prefix = 'MAINTENANCE_BACKUP_' if replica else 'MAINTENANCE_'
            self.bucket = env[prefix + 'R2_BUCKET']
            credentials = {k: env.get(prefix + k) or env.get(k) for k in backup.REQUIRED if k != 'R2_BUCKET'}
            if not all(credentials.values()):
                raise core.RuleError('维修照片存储的连接信息不完整。')
            try:
                self.client = backup.client_from_env(credentials, connect_timeout=2, read_timeout=4)
            except Exception:
                raise core.RuleError('无法连接维修照片存储，请检查配置。') from None

    def key(self, digest):
        if not isinstance(digest, str) or not re.fullmatch(r'[0-9a-f]{64}', digest):
            raise core.RuleError('照片编号无效。')
        return f'evidence/{digest[:2]}/{digest}'

    def read(self, digest):
        key = self.key(digest)
        try:
            if self.client is None:
                stream = (self.folder / key).open('rb')
            else:
                stream = self.client.get_object(Bucket=self.bucket, Key=key)['Body']
            with closing(stream):
                data = stream.read(LIMIT + 1)
        except FileNotFoundError:
            raise PhotoMissing('照片文件不存在。') from None
        except Exception as exc:
            response = getattr(exc, 'response', {})
            code = response.get('Error', {}).get('Code')
            if code in ('NoSuchKey', 'NotFound', '404'):
                raise PhotoMissing('照片文件不存在。') from None
            raise core.RuleError('照片读取失败，请检查照片存储。') from None
        if len(data) > LIMIT or hashlib.sha256(data).hexdigest() != digest:
            raise PhotoCorrupt('照片完整性校验失败。')
        return data

    def write(self, digest, data, mime):
        key = self.key(digest)
        if not 0 < len(data) <= LIMIT or hashlib.sha256(data).hexdigest() != digest:
            raise PhotoCorrupt('照片完整性校验失败。')
        try:
            if self.client is not None:
                self.client.put_object(Bucket=self.bucket, Key=key, Body=data, ContentType=mime)
            else:
                path = self.folder / key
                path.parent.mkdir(parents=True, exist_ok=True)
                with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as temp:
                    try:
                        temp.write(data)
                        temp.flush()
                        os.fsync(temp.fileno())
                        os.replace(temp.name, path)
                    finally:
                        Path(temp.name).unlink(missing_ok=True)
        except Exception:
            raise core.RuleError('照片保存失败，请重试。') from None
        self.read(digest)


def attach(db, event_id, mime, raw):
    digest = hashlib.sha256(raw).hexdigest()
    store = Store(database_path(db))
    if not db.execute('SELECT 1 FROM service_photo_objects WHERE digest=?', (digest,)).fetchone():
        store.write(digest, raw, mime)
        db.execute('INSERT INTO service_photo_objects(digest,mime,size) VALUES(?,?,?)', (digest, mime, len(raw)))
    else:
        # A repeated submission can recover the primary after a lost disk or object.
        try:
            store.read(digest)
        except (PhotoMissing, PhotoCorrupt):
            store.write(digest, raw, mime)
    db.execute('INSERT INTO service_photo_links VALUES(?,?)', (event_id, digest))
