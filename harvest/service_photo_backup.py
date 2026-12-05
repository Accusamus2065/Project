"""Incremental, verified maintenance-photo copies, also usable for isolated restores."""
import argparse
import fcntl
import hashlib
import logging
import os
import sqlite3
import threading
import time
from contextlib import closing, contextmanager
from pathlib import Path

from . import core, service_photos

POLL_SECONDS = 60
RETRY_SECONDS = 600
BATCH_SIZE = 32


def connect_existing(database, writable=False):
    mode = 'rw' if writable else 'ro'
    db = sqlite3.connect(Path(database).resolve().as_uri() + '?mode=' + mode, uri=True, timeout=15)
    db.row_factory = sqlite3.Row
    return db


def destination(database, env):
    mode = service_photos.settings(env)
    if mode == 'local':
        identity = str(Path(str(database) + '.maintenance-photo-backup').resolve())
    else:
        for prefix in ('MAINTENANCE_', 'MAINTENANCE_BACKUP_'):
            for name in ('R2_ENDPOINT_URL', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'):
                if not (env.get(prefix + name) or env.get(name)):
                    raise core.RuleError('维修照片存储的连接信息不完整。')
        endpoint = env.get('MAINTENANCE_BACKUP_R2_ENDPOINT_URL') or env['R2_ENDPOINT_URL']
        identity = endpoint.rstrip('/') + '/' + env['MAINTENANCE_BACKUP_R2_BUCKET']
    return mode, hashlib.sha256(identity.encode()).hexdigest()


def public_status(database, env=None):
    env = os.environ if env is None else env
    try:
        with closing(connect_existing(database)) as db:
            totals = dict(db.execute("""
                SELECT (SELECT count(*) FROM service_photo_links) AS linked_count,
                    (SELECT count(*) FROM service_photos) AS legacy_count,
                    (SELECT coalesce(sum(length(image)),0) FROM service_photos) AS legacy_bytes,
                    (SELECT destination FROM service_photo_copy_target WHERE id=1) AS destination,
                    count(*) AS object_count,
                    coalesce(sum(size),0) AS object_bytes,
                    count(*) FILTER (WHERE backed_up_at IS NULL) AS pending_count,
                    count(*) FILTER (WHERE backed_up_at IS NULL AND retry_after>0) AS retry_count,
                    max(backed_up_at) AS last_success
                FROM service_photo_objects""").fetchone())
    except sqlite3.Error:
        return {'status': 'failed', 'mode': 'unknown', 'message': '照片备份统计暂时无法读取。'}
    totals['total_bytes'] = totals.pop('legacy_bytes') + totals.pop('object_bytes')
    totals['total_count'] = totals['legacy_count'] + totals.pop('linked_count')
    try:
        mode, target = destination(database, env)
    except core.RuleError as exc:
        totals.pop('destination')
        return dict(totals, status='disabled', mode='unconfigured', message=str(exc))
    if totals.pop('destination') != target:
        totals.update(pending_count=totals['object_count'], retry_count=0, last_success=None)
    if not totals['object_count']:
        status, message = 'empty', '暂无独立存储的维修照片。'
    elif totals['retry_count']:
        status, message = 'failed', '部分照片未完成副本校验，系统会自动重试。'
    elif totals['pending_count']:
        status, message = 'pending', '等待复制新增照片。'
    elif mode == 'local':
        status, message = 'ok', '使用本机副本，仅用于本地运行。'
    else:
        status, message = 'ok', '当前没有待复制的照片。'
    return dict(totals, status=status, mode=mode, message=message)


@contextmanager
def operation_lock(database):
    with open(str(database) + '.photo-copy.lock', 'a') as guard:
        try:
            fcntl.flock(guard, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            yield False
        else:
            yield True


def read_verified(store, row):
    data = store.read(row['digest'])
    if len(data) != row['size']:
        raise core.RuleError('照片大小与登记不符，请核对数据库和副本。')
    return data


def copy_pending(database, env=None, limit=BATCH_SIZE, retry_now=False):
    """I/O never holds the SQLite write lock. Confirm the replica before marking success."""
    env = os.environ if env is None else env
    with closing(connect_existing(database, writable=True)) as db, operation_lock(database) as locked:
        if not locked:
            return 'busy'
        if not db.execute("SELECT 1 FROM service_photo_objects LIMIT 1").fetchone():
            return 'idle'
        _, target = destination(database, env)
        receipt = db.execute("SELECT destination FROM service_photo_copy_target WHERE id=1").fetchone()
        if not receipt or receipt[0] != target:
            with db:
                db.execute("UPDATE service_photo_objects SET backed_up_at=NULL,retry_after=0")
                db.execute("INSERT OR REPLACE INTO service_photo_copy_target(id,destination) VALUES(1,?)", (target,))
        now = int(time.time())
        rows = db.execute("""SELECT digest,size,mime FROM service_photo_objects
            WHERE backed_up_at IS NULL AND (retry_after<=? OR ?)
            ORDER BY retry_after,digest LIMIT ?""", (now, retry_now, limit)).fetchall()
        if not rows:
            return 'idle'
        try:
            primary = service_photos.Store(database, env=env)
            replica = service_photos.Store(database, replica=True, env=env)
        except core.RuleError:
            with db:
                db.executemany("UPDATE service_photo_objects SET retry_after=? WHERE digest=? AND backed_up_at IS NULL",
                               ((now + RETRY_SECONDS, row['digest']) for row in rows))
            return 'failed'
        failed = False
        for row in rows:
            digest = row['digest']
            try:
                # A previous copy can already exist after a crash or restoring an older database.
                try:
                    read_verified(replica, row)
                except (service_photos.PhotoMissing, service_photos.PhotoCorrupt):
                    data = read_verified(primary, row)
                    replica.write(digest, data, row['mime'])  # includes read-back and SHA-256 verification
            except core.RuleError:
                failed = True
                with db:
                    db.execute("UPDATE service_photo_objects SET retry_after=? WHERE digest=? AND backed_up_at IS NULL",
                               (now + RETRY_SECONDS, digest))
                continue
            with db:
                db.execute("UPDATE service_photo_objects SET backed_up_at=?,retry_after=0 WHERE digest=?",
                           (int(time.time()), digest))
        return 'failed' if failed else 'ok'


def inspect_copies(database, restore=False, env=None, local_target=False):
    """Validate both sources against the restored DB. Only rewrite a proven missing/corrupt primary."""
    with closing(connect_existing(database)) as db, operation_lock(database) as locked:
        if not locked:
            raise core.RuleError('照片复制任务正在进行，请稍后再试。')
        primary = service_photos.Store(database, env={} if local_target else env)
        replica = service_photos.Store(database, replica=True, env=env)
        checked = restored = 0
        for row in db.execute("SELECT digest,size,mime FROM service_photo_objects ORDER BY digest"):
            try:
                copy = read_verified(replica, row)
                try:
                    read_verified(primary, row)
                except (service_photos.PhotoMissing, service_photos.PhotoCorrupt):
                    if not restore:
                        raise
                    primary.write(row['digest'], copy, row['mime'])
                    restored += 1
                checked += 1
            except core.RuleError as exc:
                raise core.RuleError(f"照片 {row['digest']} 校验未完成：{exc}") from None
        return checked, restored


def start(database):
    def worker():
        while True:
            try:
                result = copy_pending(database)
                if result == 'failed':
                    logging.warning('Maintenance photo copy failed verification; pending copies will retry.')
            except Exception:
                logging.error('Maintenance photo backup unavailable; check copy storage and configuration.')
            time.sleep(POLL_SECONDS)
    thread = threading.Thread(target=worker, name='maintenance-photo-backup', daemon=True)
    thread.start()
    return thread


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=('backup', 'verify', 'restore'))
    parser.add_argument('--db', required=True, help='Existing SQLite database or an isolated restored snapshot')
    parser.add_argument('--local-target', action='store_true',
                        help='Read the configured replica; recover/verify a local photo folder alongside --db')
    args = parser.parse_args()
    if args.action == 'backup' and args.local_target:
        parser.error('--local-target applies only to verify and restore')
    try:
        if args.action == 'backup':
            result = copy_pending(args.db, limit=-1, retry_now=True)
            print('Photo backup:', result)
            return 0 if result in ('ok', 'idle') else 1
        checked, restored = inspect_copies(args.db, restore=args.action == 'restore', local_target=args.local_target)
        print(f'Photos verified: {checked}; restored: {restored}')
    except (core.RuleError, OSError, sqlite3.Error) as exc:
        parser.exit(1, f'{exc}\n')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
