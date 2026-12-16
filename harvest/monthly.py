"""Manager-only monthly summaries shared by browser preview and CSV export."""

import calendar
import csv
import datetime as dt
import io
import json
import re
from collections import defaultdict
from decimal import Decimal, ROUND_HALF_UP
from . import core


def decimal(value, scale=1):
    return format(
        (Decimal(value) / Decimal(scale)).quantize(
            Decimal(".01"), rounding=ROUND_HALF_UP
        ),
        ".2f",
    )


class _EmployeeTotal:
    def __init__(self):
        self.days = self.minutes = self.amount = 0
        self.timed_minutes = self.piece_amount = self.unresolved = 0
        self.quantities = defaultdict(int)


def _employee_totals(db, days):
    labels = dict(harvest='采摘', pack='分包', seal='封膜', semi='半成品', finished='成品')
    orders = dict(harvest=1, pack=2, seal=3, finished=4, semi=5)
    totals = defaultdict(_EmployeeTotal)
    for day in days:
        statuses = {p["id"]: p["status"] for p in core.inventory(db, day)}
        for report in db.execute(
            "SELECT user_id,minutes,amount,timed,pieces FROM reports WHERE date=? ORDER BY id", (day,)
        ):
            total = totals[report["user_id"]]
            total.days += 1
            total.minutes += report["minutes"]
            total.amount += report["amount"]
            total.timed_minutes += sum(t["minutes"] for t in json.loads(report["timed"]))
            unresolved = False
            for piece in json.loads(report["pieces"]):
                stage = piece.get("process") or piece.get("stage", "finished")
                label = piece.get("step_name") or labels[stage]
                order = piece.get("step_order") or orders.get(stage, 6)
                total.quantities[order, label, piece["unit"]] += piece["quantity"]
                total.piece_amount += piece["price"] * piece["quantity"]
                if statuses.get(piece["product_id"]) not in ("passed", "na"):
                    unresolved = True
            total.unresolved += int(unresolved)
    return totals


def build(db, user, month, kind, start_date=None, end_date=None):
    core.manager(user)
    today = dt.date.today()
    custom = start_date is not None or end_date is not None
    if custom:
        begin = core.date(start_date)
        end = core.date(end_date)
        if begin > end:
            raise core.RuleError('开始日期不能晚于结束日期')
        if (dt.date.fromisoformat(end)-dt.date.fromisoformat(begin)).days > 366:
            raise core.RuleError('单次导出日期范围不能超过 367 天')
        last = dt.date.fromisoformat(end)
        month = begin + '至' + end
    else:
        if not isinstance(month, str) or not re.fullmatch(r"\d{4}-\d{2}", month):
            raise core.RuleError("请选择有效月份（YYYY-MM）")
        try:
            start = dt.date.fromisoformat(month + "-01")
            last = start.replace(day=calendar.monthrange(start.year, start.month)[1])
        except ValueError:
            raise core.RuleError("月份无效")
        if start > today:
            raise core.RuleError("不能导出未来月份")
        end = min(last, today).isoformat()
        begin = start.isoformat()
    if kind == 'purchases':
        from . import purchasing
        return purchasing.report(db,month,begin,end,last>today)
    if kind not in ("employees", "products"):
        raise core.RuleError("报表类型无效")
    # Keep only one day's reconciliation in memory, even for annual exports.
    days = [row[0] for row in db.execute("""
        SELECT date FROM reports WHERE date BETWEEN ? AND ?
        UNION SELECT date FROM intake_counts WHERE date BETWEEN ? AND ?
        UNION SELECT date FROM direct_sales WHERE date BETWEEN ? AND ?
        ORDER BY date""", (begin, end) * 3)]
    if kind == "employees":
        totals = _employee_totals(db, days)
        title = "员工月度核算"
        columns = [
            "月份",
            "员工",
            "登录账号",
            "提交天数",
            "计件工作量（分类）",
            "计件工作时长（小时）",
            "计时工作时长（小时）",
            "总工时",
            "计件产值",
            "计时产值",
            "总产值",
            "平均每小时产值",
            "待核对日报数",
        ]
        rows = []
        for u in db.execute(
            "SELECT id,name,username,role FROM users WHERE role!='checker' ORDER BY id"
        ):
            total = totals[u["id"]]
            if u["role"] == "manager" and not total.days:
                continue
            quantity = (
                "；".join(
                    f"{label} {qty} {unit}"
                    for (order, label, unit), qty in sorted(total.quantities.items())
                )
                or "—"
            )
            minutes, amount = total.minutes, total.amount
            rows.append(
                [
                    month,
                    u["name"],
                    u["username"],
                    total.days,
                    quantity,
                    decimal(minutes - total.timed_minutes, 60),
                    decimal(total.timed_minutes, 60),
                    decimal(minutes, 60),
                    decimal(total.piece_amount, 100),
                    decimal(amount - total.piece_amount, 100),
                    decimal(amount, 100),
                    decimal(Decimal(amount) * 60, minutes * 100) if minutes else "",
                    total.unresolved,
                ]
            )
        note = "成品与半成品的计件绩效都计入；不同工序和单位的工作量分开列出，历史记录保留原分类。按员工汇总已提交日报；未提交日期不推算工时。产值沿用提交时价格，供工资核算参考，不含加班规则、扣款或其他工资项目。待核对数按日报计数。"
    else:
        title = "产品月度产量"
        columns = [
            "月份",
            "产品 / 规格",
            "单位",
            "员工报数合计",
            "实际入库合计（已填）",
            "未入库直售合计",
            "入库 + 直售（已填）",
            "净差额（仅已点货日）",
            "已点货天数",
            "待点货天数",
            "差异天数",
            "需复核天数",
            "直售未登记天数",
            "核对状态",
        ]
        groups = {}
        for day in days:
            for p in core.inventory(db, day):
                if p["stage"] != "finished":
                    continue
                if (
                    not p["contributors"]
                    and p["actual"] is None
                    and not p["sales_recorded"]
                    and not (p["process_check"] and p["process_check"]["packed"] and not p["process_check"]["sealed"])
                ):
                    continue
                g = groups.setdefault(
                    p["id"],
                    {
                        "name": core.finished_name(p),
                        "unit": p["unit"],
                        "expected": 0,
                        "actual": 0,
                        "sold": 0,
                        "difference": 0,
                        "counted": 0,
                        "pending": 0,
                        "mismatch": 0,
                        "stale": 0,
                        "unrecorded": 0,
                        "unresolved": 0,
                    },
                )
                g["unresolved"] += int(p["status"] != "passed")
                g["expected"] += p["expected"]
                g["sold"] += p["direct_sold"]
                g["unrecorded"] += int(not p["sales_recorded"])
                if p["actual"] is not None:
                    g["actual"] += p["actual"]
                    g["counted"] += 1
                    g["difference"] += p["difference"]
                for status in ("pending", "mismatch", "stale"):
                    g[status] += int((p["actual"] is None) if status == "pending" else p["has_difference"] if status == "mismatch" else p["needs_recount"])
        rows = []
        for g in sorted(groups.values(), key=lambda g: g["name"]):
            issues = g["unresolved"]
            rows.append(
                [
                    month,
                    g["name"],
                    g["unit"],
                    g["expected"],
                    g["actual"] if g["counted"] else "",
                    g["sold"],
                    g["actual"] + g["sold"] if g["counted"] else "",
                    g["difference"] if g["counted"] else "",
                    g["counted"],
                    g["pending"],
                    g["mismatch"],
                    g["stale"],
                    g["unrecorded"],
                    "待核对" if issues else "核对通过",
                ]
            )
        note = "所有成品计入产量，包括单工序成品与封膜成品；半成品不重复计入。实际入库与未入库直售分开统计；合计用于查看当天生产去向，不是仓库结存。有待点货时入库及合计不完整，无点货数据留空。净差额仅统计已点货日期，正负可能抵消，请同时检查差异天数。直售未登记暂按0，按有生产、点货或直售记录的日期统计。"
    # Put the figures used for monthly accounting first in both preview and CSV.
    order = (
        [1, 10, 7, 8, 9, 5, 6, 11, 3, 4, 12]
        if kind == "employees"
        else [1, 4, 5, 6, 13, 3, 7, 8, 9, 10, 11, 12, 2]
    )
    columns = [columns[i] for i in order]
    rows = [[row[i] for i in order] for row in rows]
    return {
        "month": month,
        "kind": kind,
        "title": title.replace("月度", "区间") if custom else title,
        "start": begin,
        "end": end,
        "partial": last > today,
        "columns": columns,
        "rows": rows,
        "note": note,
    }


def csv_cell(value):
    return (
        "'" + value
        if isinstance(value, str)
        and value.lstrip().startswith(("=", "+", "-", "@", "\t", "\r"))
        else value
    )


def to_csv(report):
    stream = io.StringIO()
    writer = csv.writer(stream)

    writer.writerow(report["columns"])
    writer.writerows([csv_cell(v) for v in row] for row in report["rows"])
    return ("\ufeff" + stream.getvalue()).encode("utf-8")
