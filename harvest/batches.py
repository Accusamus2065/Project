"""Production lot traceability, independent of physical intake reconciliation."""
import json
from . import core


def search(db, user, lot):
    core.manager(user)
    lot = core.canonical_lot(core.text(lot, 'Lot number', 80))
    rows, groups = [], {}
    for report in db.execute('SELECT r.*,u.name,u.username FROM reports r JOIN users u ON u.id=r.user_id ORDER BY r.date DESC,r.id DESC'):
        for piece in json.loads(report['pieces']):
            if piece.get('stage','finished') != 'finished' or core.canonical_lot(piece.get('lot_number', '')) != lot:
                continue
            row = dict(date=report['date'], report_id=report['id'], employee=report['name'],
                       username=report['username'], product_id=piece['product_id'],
                       product=piece['product'], unit=piece['unit'], quantity=piece['quantity'])
            rows.append(row)
            key = (piece['product_id'],piece['unit'])
            group = groups.setdefault(key,dict(product=piece['product'],unit=piece['unit'],quantity=0))
            group['quantity'] += piece['quantity']
    if not rows and not (lot.isascii() and lot.isalnum()):
        raise core.RuleError('批号只能包含连续的英文字母和数字，不能含空格或符号')
    return dict(lot_number=lot, rows=rows, products=list(groups.values()))


def product_numbers(db, product_id):
    """Read identifiers only. Employee suggestions never include report totals or authors."""
    rows = db.execute("""
        SELECT DISTINCT json_extract(p.value, '$.lot_number') AS number
        FROM reports r, json_each(r.pieces) p
        WHERE json_extract(p.value, '$.product_id')=?
          AND coalesce(json_extract(p.value, '$.stage'), 'finished')='finished'
          AND json_extract(p.value, '$.lot_number') IS NOT NULL
    """, (product_id,))
    return {core.canonical_lot(r['number']) for r in rows}


def suggestions(db, user, product_id):
    if user['role'] not in ('employee', 'manager'):
        raise core.RuleError('无权查看计件批号')
    pid = core.number(product_id, '产品', minimum=1)
    hidden = {r[0] for r in db.execute('SELECT number FROM hidden_batches WHERE product_id=?', (pid,))}
    return {'numbers': sorted(n for n in product_numbers(db, pid) - hidden
                              if n.isascii() and n.isalnum() and len(n) <= 80)}


def set_visibility(db, user, data):
    core.manager(user)
    pid = core.number(data.get('product_id'), '产品', minimum=1)
    lot = core.canonical_lot(core.text(data.get('number'), '批号', 80))
    hidden = data.get('hidden')
    if type(hidden) is not bool or lot not in product_numbers(db, pid):
        raise core.RuleError('请选择已有的产品批号')
    if hidden:
        db.execute('INSERT OR IGNORE INTO hidden_batches VALUES(?,?)', (pid, lot))
    else:
        db.execute('DELETE FROM hidden_batches WHERE product_id=? AND number=?', (pid, lot))
    return {'ok': True}


def catalog(db, user, day=None, view='active'):
    """Daily totals include archived lots. Directories use current visibility."""
    core.manager(user)
    if view not in ('active', 'hidden'):
        raise core.RuleError('批号状态无效')
    hidden = {(r['product_id'], r['number']) for r in db.execute('SELECT * FROM hidden_batches')}
    query = 'SELECT pieces FROM reports'
    params = ()
    if day is not None:
        query += ' WHERE date=?'
        params = (core.date(day),)
    products = {}
    for report in db.execute(query + ' ORDER BY date DESC, id DESC', params):
        for piece in json.loads(report['pieces']):
            lot = core.canonical_lot(piece.get('lot_number', ''))
            if not lot or piece.get('stage', 'finished') != 'finished':
                continue
            pid = piece['product_id']
            if day is None and ((pid, lot) in hidden) != (view == 'hidden'):
                continue
            key = (pid, piece['unit'])
            group = products.setdefault(key, dict(product_id=pid, product=piece['product'], unit=piece['unit'], lots={}))
            quantities = group['lots']
            quantities[lot] = quantities.get(lot, 0) + piece['quantity']
    for group in products.values():
        group['lots'] = [dict(number=n, quantity=q) for n, q in group['lots'].items()]
    return {'products': list(products.values())}
