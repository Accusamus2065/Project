"""Run with python3 -m scripts.benchmark. Uses only a disposable synthetic database."""
import argparse
import datetime as dt
import hashlib
import io
import json
import statistics
import tempfile
import time
import tracemalloc
from contextlib import closing
from pathlib import Path
from types import SimpleNamespace

from harvest import core, production


def seed(path, annual):
    dates = [(dt.date(2025, 1, 1) + dt.timedelta(days=i)).isoformat()
             for i in range(365 if annual else 31)]
    core.initialize(path)
    with closing(core.connect(path)) as db, db:
        db.executemany("INSERT INTO users(username,name,role,rate,password) VALUES(?,?,?,1000,'')",
                       [(str(i), str(i), 'employee' if i else 'manager') for i in range(101)])
        db.execute("INSERT INTO sessions VALUES(?,1,'test',4102444800)", (hashlib.sha256(b'test').hexdigest(),))
        db.executemany("INSERT INTO products(product,stage,price,start_date) VALUES(?,?,1,'2020-01-01')",
                       [(str(i), 'semi' if i % 2 else 'finished') for i in range(1, 201)])
        db.executemany("INSERT INTO process_links(source_id,target_id,start_date) VALUES(?,?,'2020-01-01')",
                       [(i, i+1) for i in range(1, 201, 2)])
        for i in range(100):
            pieces = json.dumps([dict(product_id=p, product=str(p), unit='box', price=1, quantity=1,
                                      stage='semi' if p % 2 else 'finished') for p in (2*i+1, 2*i+2)])
            db.executemany("""INSERT INTO reports(user_id,date,minutes,rate,timed,pieces,amount)
                              VALUES(?,?,60,1000,'[]',?,2)""",
                           [(i+2, day, pieces) for day in dates])
        db.executemany("""INSERT INTO repairs(equipment,location,issue,creator,created_by,created,status)
                          VALUES('pump','A','test',1,'0','2025-01-01',?)""",
                       (('closed' if i < 50000 else 'open',) for i in range(50010)))


def benchmark(path, annual):
    app = production.application(SimpleNamespace(database=path, demo=True, secure=False))

    def get(url):
        route, _, query = url.partition('?')
        headers = []
        body, = app({'PATH_INFO': route, 'QUERY_STRING': query, 'wsgi.input': io.BytesIO(),
                     'HTTP_COOKIE': 'harvest_session=test'}, lambda status, _: headers.append(status))
        assert headers == ['200 OK'], headers
        return body

    period = 'start=2025-01-01&end=2025-12-31' if annual else 'month=2025-01'
    urls = [f'/api/monthly?{period}&kind={kind}' for kind in ('employees', 'products')]
    if not annual:
        urls += ['/app.js', '/api/repair-pending', '/api/state?date=2025-01-01', '/api/export?date=2025-01-01']
    for url in urls:
        digest = hashlib.sha256(get(url)).hexdigest()
        times = []
        for _ in range(3 if annual else 11):
            start = time.perf_counter()
            body = get(url)
            times.append((time.perf_counter()-start)*1000)
            assert hashlib.sha256(body).hexdigest() == digest
        tracemalloc.start()
        get(url)
        peak = tracemalloc.get_traced_memory()[1]
        tracemalloc.stop()
        print(url, f'{statistics.median(times):.3f} ms median, {peak/1024:.1f} KiB peak', digest, flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--annual', action='store_true', help='Run a full year of daily reports')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as folder:
        database = Path(folder) / 'benchmark.sqlite3'
        seed(database, args.annual)
        benchmark(database, args.annual)
