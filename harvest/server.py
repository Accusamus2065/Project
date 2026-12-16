"""Local preview server; bind behind an IT-managed HTTPS reverse proxy for deployment."""

import argparse
import csv
import datetime as dt
import hashlib
import io
import json
import os
import secrets
import sqlite3
import time
from contextlib import closing
from functools import lru_cache
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from socketserver import TCPServer
from urllib.parse import parse_qs, urlparse
from . import service_history, core, monthly, audit_log, purchasing, repairs, maintenance, external_maintenance

WEB = Path(__file__).with_name("web")


class PreviewServer(ThreadingHTTPServer):
    def server_bind(self):
        # The loopback preview needs no reverse DNS lookup, even when offline.
        if self.server_address[0] != "127.0.0.1":
            return super().server_bind()
        TCPServer.server_bind(self)
        self.server_name = "localhost"
        self.server_port = self.server_address[1]


@lru_cache(maxsize=16)
def _asset(path, version):
    """Cache public files only. A changed file identity or timestamp forces a reload."""
    body = path.read_bytes()
    return body, '"' + hashlib.sha256(body).hexdigest() + '"'


class Handler(BaseHTTPRequestHandler):
    def send(
        self,
        status,
        payload,
        content_type="application/json; charset=utf-8",
        cookie=None,
        cache_control="no-store",
        etag=None,
        filename=None,
    ):
        body = (
            json.dumps(payload, ensure_ascii=False).encode()
            if isinstance(payload, (dict, list))
            else payload
        )
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache_control)
        if filename:
            self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
        if etag:
            self.send_header("ETag", etag)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
        )
        if cookie:
            self.send_header("Set-Cookie", cookie)
        self.end_headers()
        self.wfile.write(body)

    def cookie(self, token, age=43200):
        return (
            f"harvest_session={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={age}"
            + ("; Secure" if self.server.secure else "")
        )

    def session(self, db):
        cookies = SimpleCookie()
        try:
            cookies.load(self.headers.get("Cookie", ""))
            token = cookies["harvest_session"].value
        except (KeyError, ValueError):
            return None, None
        digest = hashlib.sha256(token.encode()).hexdigest()
        s = db.execute(
            "SELECT * FROM sessions WHERE token=? AND expires>?",
            (digest, int(time.time())),
        ).fetchone()
        return (
            (
                db.execute(
                    "SELECT * FROM users WHERE id=? AND deleted=0", (s["user_id"],)
                ).fetchone(),
                s,
            )
            if s
            else (None, None)
        )

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path in (
            "/",
            "/app.js",
            "/style.css",
            "/schedule-print.css",
            "/favicon.svg",
            "/nebo-logo.webp",
            "/nebo-icon.png",
            "/apple-touch-icon.png",
            "/icon-192.png",
            "/icon-512.png",
            "/manifest.webmanifest",
            "/audit.js",
            "/purchases.js",
            "/repairs.js",
            "/maintenance.js",
            "/external-maintenance.js",
        ):
            name = {"/": "index.html"}.get(parsed.path, parsed.path[1:])
            mime = {
                "html": "text/html",
                "js": "text/javascript",
                "css": "text/css",
                "svg": "image/svg+xml",
                "webp": "image/webp",
                "png": "image/png",
                "webmanifest": "application/manifest+json",
            }[name.split(".")[-1]]
            path = WEB / name
            stat = path.stat()
            body, etag = _asset(path, (stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns))
            # Revalidate on every visit: reuse unchanged assets without serving old code.
            matches = [value.strip().removeprefix("W/") for value in
                       self.headers.get("If-None-Match", "").split(",")]
            unchanged = etag in matches or "*" in matches
            return self.send(304 if unchanged else 200, b"" if unchanged else body,
                             mime + "; charset=utf-8", cache_control="no-cache", etag=etag)
        if parsed.path == "/api/config":
            return self.send(200, {"demo": self.server.demo})
        with closing(core.connect(self.server.database)) as db, db:
            user, session = self.session(db)
            if not user:
                return self.send(401, {"error": "请先登录"})
            try:
                if parsed.path == "/api/service-photo":
                    key = core.number(parse_qs(parsed.query).get("id",[None])[0],"照片",minimum=1)
                    image,mime = service_history.photo(db,user,key)
                    return self.send(200,image,mime)
                if parsed.path == "/api/service-rates":
                    year = core.number(parse_qs(parsed.query).get("year",[None])[0],"年度",minimum=2000,maximum=2199)
                    return self.send(200,service_history.rates(db,user,year))
                if parsed.path == "/api/service-transfer-options":
                    query = parse_qs(parsed.query)
                    return self.send(200,service_history.transfer_options(
                        db,user,query.get("flow",[None])[0],query.get("id",[None])[0]))
                if parsed.path == "/api/maintenance-forecast":
                    flags = repairs.permissions(db,user)
                    if not (flags["verify"] or flags["repair"]):
                        raise core.RuleError("没有维护权限")
                    month = parse_qs(parsed.query).get("month",[""])[0]
                    try:
                        start = dt.date.fromisoformat(month+"-01")
                        if start.strftime("%Y-%m")!=month or not 2000<=start.year<=2199:
                            raise ValueError
                    except ValueError:
                        raise core.RuleError("请选择有效月份")
                    end = start.replace(day=28)+dt.timedelta(days=4)
                    end = end.replace(day=1)-dt.timedelta(days=1)
                    maintenance.synchronize(db)
                    return self.send(200,maintenance.forecast(db,start,end))
                if parsed.path == "/api/external-maintenance":
                    return self.send(200, external_maintenance.listing(db,user))
                if parsed.path == "/api/equipment":
                    return self.send(200,maintenance.equipment_catalog(db,user))
                if parsed.path == "/api/maintenance":
                    return self.send(200, maintenance.listing(db,user))
                if parsed.path in ("/api/state","/api/repair-pending"):
                    maintenance.synchronize(db)
                    db.commit()
                if parsed.path == "/api/repair-pending":
                    flags = repairs.permissions(db,user)
                    pm_count = maintenance.pending_count(db,user,flags)
                    external_count = external_maintenance.pending_count(db,user,flags)
                    return self.send(200, {"count": repairs.pending_count(db,user,flags) + pm_count + external_count,
                                           "pm_count": pm_count,"external_count":external_count})
                if parsed.path == "/api/repairs":
                    return self.send(200, repairs.listing(db,user))
                if parsed.path == "/api/purchases":
                    return self.send(200, purchasing.listing(db,user))
                if parsed.path == "/api/purchase-receipt":
                    level = purchasing.require(db,user)
                    oid = core.number(parse_qs(parsed.query).get("id",[""])[0],"采购单",minimum=1)
                    row = db.execute("SELECT creator,receipt FROM purchases WHERE id=?", (oid,)).fetchone()
                    if not row or not row["receipt"] or (level=="apply" and row["creator"]!=user["id"]):
                        raise core.RuleError("凭证不可用")
                    body = purchasing.receipt_store(self.server.database,row["receipt"])
                    ext = row["receipt"].split(".")[-1]
                    return self.send(200,body,"application/octet-stream",filename=f"purchase-{oid}.{ext}")
                if parsed.path in ("/api/batch-catalog", "/api/batch-suggestions"):
                    from . import batches
                    query = parse_qs(parsed.query)
                    db.execute("BEGIN")
                    if parsed.path.endswith("suggestions"):
                        return self.send(200, batches.suggestions(db, user, query.get("product_id", [""])[0]))
                    return self.send(200, batches.catalog(db, user, query.get("date", [None])[0],
                                                          query.get("view", ["active"])[0]))
                if parsed.path == "/api/batch-search":
                    from . import batches
                    db.execute('BEGIN')
                    return self.send(200, batches.search(db,user,parse_qs(parsed.query).get('lot',[''])[0]))
                if parsed.path == "/api/audit":
                    db.execute("BEGIN")
                    return self.send(200, audit_log.browse(db, user,
                        {k:v[0] for k,v in parse_qs(parsed.query).items()}))
                if parsed.path in ("/api/monthly", "/api/monthly-export"):
                    query = parse_qs(parsed.query)
                    db.execute("BEGIN")
                    report = monthly.build(
                        db,
                        user,
                        query.get("month", [""])[0],
                        query.get("kind", [""])[0],
                        query.get("start", [None])[0], query.get("end", [None])[0],
                    )
                    if parsed.path == "/api/monthly-export":
                        return self.send(
                            200, monthly.to_csv(report), "text/csv; charset=utf-8"
                        )
                    return self.send(200, report)
                today = core.business_today()
                day = core.date(parse_qs(parsed.query).get("date", [today.isoformat()])[0], today=today)
                # All totals and reconciliation signatures must share one read snapshot.
                db.execute("BEGIN")
                if parsed.path == "/api/report-correction":
                    return self.send(200, core.report_correction(db, user, day))
                if parsed.path == "/api/state":
                    data = core.state(db, user, day)
                    data["csrf"] = session["csrf"]
                    return self.send(200, data)
                if parsed.path == "/api/export":
                    core.manager(user)
                    stream = io.StringIO()
                    writer = csv.writer(stream)
                    writer.writerow(
                        [
                            "日期",
                            "员工",
                            "类型",
                            "产品/备注",
                            "数量",
                            "单位",
                            "计时小时",
                            "单价/时薪",
                            "明细金额",
                            "当天总工时",
                            "当天总金额",
                            "平均每小时产值",
                            "入库核对",
                        ]
                    )

                    for r in core.report_rows(db, day, core.inventory(db, day)):
                        suffix = [
                            r["minutes"] / 60,
                            f"{r['amount']/100:.2f}",
                            f"{r['amount']*60/r['minutes']/100:.2f}",
                            r["status"],
                        ]
                        for p in r["pieces"]:
                            writer.writerow(
                                [
                                    monthly.csv_cell(v)
                                    for v in [
                                        day,
                                        r["name"],
                                        "计件",
                                        p["product"],
                                        p["quantity"],
                                        p["unit"],
                                        "",
                                        f"{p['price']/100:.2f}",
                                        f"{p['price']*p['quantity']/100:.2f}",
                                        *suffix,
                                    ]
                                ]
                            )
                        elapsed = 0
                        for t in r["timed"]:
                            line_amount = core.money(
                                r["rate"], elapsed + t["minutes"]
                            ) - core.money(r["rate"], elapsed)
                            elapsed += t["minutes"]
                            writer.writerow(
                                [
                                    monthly.csv_cell(v)
                                    for v in [
                                        day,
                                        r["name"],
                                        "计时",
                                        t["memo"],
                                        "",
                                        "",
                                        t["minutes"] / 60,
                                        f"{r['rate']/100:.2f}",
                                        f"{line_amount/100:.2f}",
                                        *suffix,
                                    ]
                                ]
                            )
                    return self.send(
                        200,
                        ("\ufeff" + stream.getvalue()).encode(),
                        "text/csv; charset=utf-8",
                    )
                return self.send(404, {"error": "页面不存在"})
            except core.RuleError as e:
                return self.send(400, {"error": str(e)})

    def do_POST(self):
        # Mutations require JSON plus a session-bound CSRF token. Login also checks Origin.
        origin = self.headers.get("Origin")
        expected_origin = self.server.origin or (
            "http://" + self.headers.get("Host", "")
        )
        if origin and origin != expected_origin:
            return self.send(403, {"error": "请求来源不允许"})
        if self.headers.get("Content-Type", "").split(";")[0] != "application/json":
            return self.send(415, {"error": "仅接受 JSON 请求"})
        try:
            length = int(self.headers.get("Content-Length", "0"))
            limit = 100000
            if self.path == "/api/purchase_close":
                with closing(core.connect(self.server.database)) as db:
                    user, session = self.session(db)
                    if not user or purchasing.access(db,user) != 'manage' or not secrets.compare_digest(
                            self.headers.get("X-CSRF-Token",""),session["csrf"]):
                        return self.send(403, {"error":"无权上传采购凭证"})
                limit = purchasing.CLOSE_BODY_LIMIT
            action = self.path.removeprefix("/api/")
            transition = service_history.ACTIONS.get(action)
            photo_permission = "create" if action == "repair_create" else None
            if transition:
                photo_permission = "repair" if transition[1] == "submit" else "verify"
            if photo_permission and length > limit:
                with closing(core.connect(self.server.database)) as db:
                    user, session = self.session(db)
                    if not user or not secrets.compare_digest(self.headers.get("X-CSRF-Token",""),session["csrf"]) or not repairs.permissions(db,user)[photo_permission]:
                        return self.send(403,{"error":"无权上传维护照片"})
                limit = 4*((service_history.PHOTO_LIMIT+2)//3)+100000
            if not 0 < length <= limit:
                return self.send(413, {"error": "请求大小无效"})
            data = json.loads(self.rfile.read(length))
            if not isinstance(data, dict):
                raise ValueError()
        except (ValueError, UnicodeError):
            return self.send(400, {"error": "请求内容无效"})
        action = self.path.removeprefix("/api/")
        with closing(core.connect(self.server.database)) as db, db:
            try:
                db.execute("BEGIN IMMEDIATE")
                if action == "login":
                    username = core.text(data.get("username"), "登录名", 60)
                    now = int(time.time())
                    key = self.client_address[0] + ":" + username
                    limit = db.execute(
                        "SELECT * FROM login_limits WHERE key=?", (key,)
                    ).fetchone()
                    if limit and limit["expires"] > now and limit["attempts"] >= 10:
                        return self.send(
                            429, {"error": "尝试次数过多，请 15 分钟后重试"}
                        )
                    user = db.execute(
                        "SELECT * FROM users WHERE username=? AND deleted=0", (username,)
                    ).fetchone()
                    if not user or not core.password_ok(
                        data.get("password"), user["password"]
                    ):
                        attempts = (
                            limit["attempts"] + 1
                            if limit and limit["expires"] > now
                            else 1
                        )
                        expires = (
                            limit["expires"]
                            if limit and limit["expires"] > now
                            else now + 900
                        )
                        db.execute(
                            "INSERT INTO login_limits VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET attempts=excluded.attempts,expires=excluded.expires",
                            (key, attempts, expires),
                        )
                        db.commit()
                        return self.send(401, {"error": "账号或密码不正确"})
                    db.execute("DELETE FROM login_limits WHERE key=?", (key,))
                    db.execute("DELETE FROM sessions WHERE expires<=?", (now,))
                    token, csrf = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
                    db.execute(
                        "INSERT INTO sessions VALUES(?,?,?,?)",
                        (
                            hashlib.sha256(token.encode()).hexdigest(),
                            user["id"],
                            csrf,
                            now + 43200,
                        ),
                    )
                    db.commit()
                    return self.send(200, {"ok": True}, cookie=self.cookie(token))
                user, session = self.session(db)
                if not user:
                    return self.send(401, {"error": "请先登录"})
                if not secrets.compare_digest(
                    self.headers.get("X-CSRF-Token", ""), session["csrf"]
                ):
                    return self.send(403, {"error": "会话校验失败，请刷新后重试"})
                if action == "logout":
                    db.execute(
                        "DELETE FROM sessions WHERE token=?", (session["token"],)
                    )
                    db.commit()
                    return self.send(200, {"ok": True}, cookie=self.cookie("", 0))
                result = core.mutate(db, user, action, data)
                db.commit()
                return self.send(200, result)
            except core.RuleError as e:
                db.rollback()
                return self.send(400, {"error": str(e)})
            except sqlite3.IntegrityError:
                db.rollback()
                return self.send(
                    409, {"error": "账号、产品名称或当天日报已存在，请刷新确认"}
                )
            except Exception:
                db.rollback()
                import traceback

                traceback.print_exc()
                return self.send(
                    500, {"error": "保存失败，未写入数据。请重试或联系管理员"}
                )


def seed(path):
    with closing(core.connect(path)) as db, db:
        if db.execute("SELECT COUNT(*) FROM users").fetchone()[0]:
            # Existing demo accounts keep their credentials and data.
            if not db.execute(
                "SELECT 1 FROM users WHERE username='checker'"
            ).fetchone():
                db.execute(
                    "INSERT INTO users(username,name,role,rate,password) VALUES(?,?,?,?,?)",
                    (
                        "checker",
                        "李点货",
                        "checker",
                        0,
                        core.password_hash("Harvest2026!"),
                    ),
                )
            return
        for username, name, role, rate in [
            ("manager", "陈经理", "manager", 2000),
            ("employee", "林晓", "employee", 1760),
            ("employee2", "王明", "employee", 1850),
            ("checker", "李点货", "checker", 0),
        ]:
            db.execute(
                "INSERT INTO users(username,name,role,rate,password) VALUES(?,?,?,?,?)",
                (username, name, role, rate, core.password_hash("Harvest2026!")),
            )
        today = core.business_today().isoformat()
        for product, price in [("两磅平菇", 100), ("三磅香菇", 106), ("金针菇", 85)]:
            db.execute(
                "INSERT INTO products(product,price,start_date) VALUES(?,?,?)",
                (product, price, today),
            )
        actor = db.execute("SELECT * FROM users WHERE id=3").fetchone()
        core.save_report(
            db,
            actor,
            {
                "date": today,
                "piece_hours": 6.5,
                "pieces": [
                    {"product_id": 1, "quantity": 5},
                    {"product_id": 2, "quantity": 10},
                ],
                "timed": [{"hours": 1.5, "memo": "接种、上包"}],
            },
        )


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--demo", action="store_true")
    parser.add_argument("--init-admin", action="store_true")
    parser.add_argument("--db")
    parser.add_argument("--port", type=int, default=8774)
    parser.add_argument("--host", default="127.0.0.1")
    args = parser.parse_args()
    path = args.db or ("data/demo.sqlite3" if args.demo else "data/harvest.sqlite3")
    core.initialize(path)
    if args.demo:
        seed(path)
        from . import product_flows
        with closing(core.connect(path)) as db, db:
            product_flows.sync_legacy(db)
    if args.init_admin:
        import getpass

        with closing(core.connect(path)) as db, db:
            if db.execute("SELECT 1 FROM users").fetchone():
                raise SystemExit(
                    "Database already has users; use manager account management."
                )
            password = os.environ.get("HARVEST_ADMIN_PASSWORD") or getpass.getpass(
                "Admin password (10+ characters): "
            )
            db.execute(
                "INSERT INTO users(username,name,role,rate,password) VALUES(?,?,?,?,?)",
                ("admin", "管理员", "manager", 0, core.password_hash(password)),
            )
        print("Created admin. Start without --init-admin.")
        return
    with closing(core.connect(path)) as db, db:
        if not db.execute("SELECT 1 FROM users").fetchone():
            raise SystemExit(
                "Run python3 -m harvest.server --init-admin first, or use --demo."
            )
    server = PreviewServer((args.host, args.port), Handler)
    server.database, server.demo = path, args.demo
    server.origin = os.environ.get("HARVEST_ORIGIN")
    server.secure = os.environ.get("HARVEST_SECURE_COOKIE") == "1"
    print(f"Harvest running at http://{args.host}:{args.port}", flush=True)
    from . import service_photo_backup
    service_photo_backup.start(path)
    server.serve_forever()


if __name__ == "__main__":
    main()
