#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
db=data/fresh-demo.sqlite3
if [ ! -e "$db" ]; then
    python3 scripts/create_demo.py "$db"
fi
exec python3 -m harvest.server --demo --db "$db" --host 127.0.0.1
