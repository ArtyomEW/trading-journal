"""Торговая статистика: сводка, разбивки по признакам, кривая капитала."""
from __future__ import annotations

from collections import defaultdict
from datetime import datetime
from statistics import median, pstdev

from .sessions import ORDER as SESSION_ORDER
from typing import Callable, Iterable

WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"]
DIRECTIONS = {"long": "Long", "short": "Short"}

GROUPINGS: dict[str, tuple[str, Callable[[dict], Iterable[str]]]] = {
    "strategy":  ("Стратегия",       lambda t: [t.get("strategy") or "— без стратегии"]),
    "symbol":    ("Инструмент",      lambda t: [t["symbol"]]),
    "direction": ("Направление",     lambda t: [DIRECTIONS[t["direction"]]]),
    "market":    ("Рынок",           lambda t: [t.get("market") or "—"]),
    "account":   ("Счёт",            lambda t: [t.get("account") or "—"]),
    "timeframe": ("Таймфрейм",       lambda t: [t.get("timeframe") or "—"]),
    "weekday":   ("День недели",     lambda t: [f"{datetime.fromisoformat(t['opened_at']).weekday() + 1} {WEEKDAYS[datetime.fromisoformat(t['opened_at']).weekday()]}"]),
    "hour":      ("Час открытия",    lambda t: [f"{t['opened_at'][11:13]}:00"]),
    "session":   ("Торговая сессия", lambda t: [t.get("session") or "—"]),
    "month":     ("Месяц",           lambda t: [(t.get("closed_at") or t["opened_at"])[:7]]),
    "tag":       ("Тег",             lambda t: t.get("tags") or ["— без тегов"]),
    "mistake":   ("Ошибка",          lambda t: t.get("mistakes") or ["— без ошибок"]),
    "rating":    ("Оценка",          lambda t: [f"{t['rating']}★" if t.get("rating") else "—"]),
    "plan":      ("Следовал плану",  lambda t: [{1: "да", 0: "нет"}.get(t.get("followed_plan"), "—")]),
    "holding":   ("Время в сделке",  lambda t: [_holding_bucket(t.get("holding_minutes"))]),
    "rules":     ("Чек-лист стратегии", lambda t: [_rules_bucket(t)]),
}

R_BUCKETS = [(-1e18, -2, "< −2R"), (-2, -1, "−2…−1R"), (-1, 0, "−1…0R"), (0, 1, "0…1R"),
             (1, 2, "1…2R"), (2, 3, "2…3R"), (3, 1e18, "> 3R")]


def _rules_bucket(t: dict) -> str:
    if not t.get("rules_total"):
        return "3) без чек-листа"
    return "1) все правила" if len(t.get("rules_checked") or []) >= t["rules_total"] else "2) правила нарушены"


def _holding_bucket(minutes: float | None) -> str:
    if minutes is None:
        return "—"
    for limit, name in ((15, "1) < 15 мин"), (60, "2) 15–60 мин"), (240, "3) 1–4 ч"),
                        (1440, "4) 4–24 ч"), (10080, "5) 1–7 дн")):
        if minutes < limit:
            return name
    return "6) > 7 дн"


def _r(x: float | None, nd: int = 2) -> float | None:
    return None if x is None else round(x, nd)


def as_r(trades: list[dict]) -> list[dict]:
    """Копии сделок, где «результат» (поле pnl) — это R. Тогда вся статистика считается в R."""
    return [dict(t, pnl=t.get("r_multiple"), fees=0) for t in trades]


def closed_only(trades: list[dict]) -> list[dict]:
    # При импорте бывает известна только дата сделки. Подставляем её лишь для
    # календаря и сортировки, не приписывая сделке нулевую длительность.
    return [t if t.get("closed_at") else dict(t, closed_at=t["opened_at"])
            for t in trades if t["status"] == "closed" and t.get("pnl") is not None]


def summarize(trades: list[dict], starting_balance: float | None = None) -> dict:
    """Ключевые метрики по набору сделок.

    starting_balance — депозит на начало периода; если задан, считаются доходность,
    просадка и риск в процентах.
    """
    closed = sorted(closed_only(trades), key=lambda t: (t["closed_at"] or "", t["id"]))
    n = len(closed)
    open_count = sum(1 for t in trades if t["status"] == "open")
    base = {"trades": n, "open_trades": open_count, "total_records": len(trades)}
    if n == 0:
        return base | {"net_pnl": 0.0}

    pnls = [t["pnl"] for t in closed]
    wins = [p for p in pnls if p > 0]
    losses = [p for p in pnls if p < 0]
    gross_profit, gross_loss = float(sum(wins)), float(-sum(losses))
    avg_win = gross_profit / len(wins) if wins else None
    avg_loss = -gross_loss / len(losses) if losses else None
    rs = [t["r_multiple"] for t in closed if t.get("r_multiple") is not None]
    holds = [t["holding_minutes"] for t in closed if t.get("holding_minutes") is not None]

    # Кривая капитала и просадка. Без депозита — от нуля в деньгах,
    # с депозитом — ещё и в процентах от пикового баланса.
    start = starting_balance if starting_balance and starting_balance > 0 else None
    equity, peak, max_dd, max_dd_pct, max_dd_bal_pct = 0.0, 0.0, 0.0, None, None
    bal_peak = start or 0.0
    curve, risk_pcts = [], []
    for t in closed:
        balance_before = (start or 0.0) + equity
        if start and t.get("risk") and balance_before > 0:
            risk_pcts.append(t["risk"] / balance_before * 100)
        equity += t["pnl"]
        peak = max(peak, equity)
        dd = peak - equity
        if dd > max_dd:
            max_dd = dd
            max_dd_pct = dd / peak * 100 if peak > 0 else None
        if start:
            bal = start + equity
            bal_peak = max(bal_peak, bal)
            dd_pct = (bal_peak - bal) / bal_peak * 100 if bal_peak > 0 else 0
            max_dd_bal_pct = max(max_dd_bal_pct or 0.0, dd_pct)
        curve.append({"id": t["id"], "no": t.get("no"), "date": t["closed_at"], "symbol": t["symbol"],
                      "pnl": _r(t["pnl"], 4), "equity": _r(equity, 4),
                      "balance": _r(start + equity, 4) if start else None,
                      "pct": _r(equity / start * 100, 2) if start else None})

    # По дням (для календаря)
    daily: dict[str, dict] = {}
    for t in closed:
        d = daily.setdefault(t["closed_at"][:10], {"date": t["closed_at"][:10], "pnl": 0.0, "trades": 0, "wins": 0})
        d["pnl"] += t["pnl"]
        d["trades"] += 1
        d["wins"] += t["pnl"] > 0
    for d in daily.values():
        d["pnl"] = _r(d["pnl"], 4)
    green_days = sum(1 for d in daily.values() if d["pnl"] > 0)

    # Распределение R
    r_dist = [{"key": label, "count": sum(1 for r in rs if lo <= r < hi)} for lo, hi, label in R_BUCKETS]

    # Дисциплина по чек-листу
    checklist = [t for t in closed if t.get("rules_total")]

    # Серии
    best_win_streak = best_loss_streak = cur_w = cur_l = 0
    for p in pnls:
        cur_w, cur_l = (cur_w + 1, 0) if p > 0 else ((0, cur_l + 1) if p < 0 else (0, 0))
        best_win_streak, best_loss_streak = max(best_win_streak, cur_w), max(best_loss_streak, cur_l)
    current_streak = cur_w if cur_w else -cur_l

    best = max(closed, key=lambda t: t["pnl"])
    worst = min(closed, key=lambda t: t["pnl"])
    plan = [t for t in closed if t.get("followed_plan") is not None]
    rated = [t["rating"] for t in closed if t.get("rating")]

    return base | {
        "wins": len(wins),
        "losses": len(losses),
        "breakeven": n - len(wins) - len(losses),
        "win_rate": _r(len(wins) / n * 100, 1),
        "net_pnl": _r(sum(pnls), 4),
        "gross_profit": _r(gross_profit, 4),
        "gross_loss": _r(gross_loss, 4),
        "fees": _r(sum(t.get("fees") or 0 for t in closed), 4),
        "profit_factor": _r(gross_profit / gross_loss, 2) if gross_loss else None,
        "avg_win": _r(avg_win, 4),
        "avg_loss": _r(avg_loss, 4),
        "payoff_ratio": _r(avg_win / -avg_loss, 2) if avg_win and avg_loss else None,
        "expectancy": _r(sum(pnls) / n, 4),
        "median_pnl": _r(median(pnls), 4),
        "pnl_stdev": _r(pstdev(pnls), 4) if n > 1 else None,
        "trades_with_r": len(rs),
        "avg_r": _r(sum(rs) / len(rs), 2) if rs else None,
        "total_r": _r(sum(rs), 2) if rs else None,
        "max_drawdown": _r(max_dd, 4),
        "max_drawdown_pct_of_peak": _r(max_dd_pct, 1),
        "max_win_streak": best_win_streak,
        "max_loss_streak": best_loss_streak,
        "current_streak": current_streak,
        "avg_holding_minutes": _r(sum(holds) / len(holds), 1) if holds else None,
        "best_trade": {"id": best["id"], "no": best.get("no"), "symbol": best["symbol"], "pnl": best["pnl"], "date": best["closed_at"]},
        "worst_trade": {"id": worst["id"], "no": worst.get("no"), "symbol": worst["symbol"], "pnl": worst["pnl"], "date": worst["closed_at"]},
        "plan_followed_pct": _r(sum(t["followed_plan"] for t in plan) / len(plan) * 100, 1) if plan else None,
        "avg_rating": _r(sum(rated) / len(rated), 2) if rated else None,
        "starting_balance": _r(start, 4) if start else None,
        "ending_balance": _r(start + sum(pnls), 4) if start else None,
        "return_pct": _r(sum(pnls) / start * 100, 2) if start else None,
        "max_drawdown_pct": _r(max_dd_bal_pct, 2) if start else None,
        "avg_risk_pct": _r(sum(risk_pcts) / len(risk_pcts), 2) if risk_pcts else None,
        "max_risk_pct": _r(max(risk_pcts), 2) if risk_pcts else None,
        "trading_days": len(daily),
        "green_days": green_days,
        "green_days_pct": _r(green_days / len(daily) * 100, 1) if daily else None,
        "best_day": max(daily.values(), key=lambda d: d["pnl"]) if daily else None,
        "worst_day": min(daily.values(), key=lambda d: d["pnl"]) if daily else None,
        "rules_compliance_pct": _r(sum(len(t["rules_checked"]) / t["rules_total"] for t in checklist)
                                   / len(checklist) * 100, 1) if checklist else None,
        "trades_with_checklist": len(checklist),
        "r_distribution": r_dist,
        "daily": sorted(daily.values(), key=lambda d: d["date"]),
        "first_date": closed[0]["closed_at"],
        "last_date": closed[-1]["closed_at"],
        "equity_curve": curve,
    }


def group_by(trades: list[dict], key: str) -> list[dict]:
    """Разбивка статистики по признаку (см. GROUPINGS)."""
    if key not in GROUPINGS:
        raise ValueError(f"Неизвестная группировка «{key}». Доступно: {', '.join(GROUPINGS)}")
    _, fn = GROUPINGS[key]
    buckets: dict[str, list[dict]] = defaultdict(list)
    for t in closed_only(trades):
        for k in fn(t):
            buckets[k].append(t)
    rows = []
    for k, items in buckets.items():
        s = summarize(items)
        rows.append({
            "key": k, "trades": s["trades"], "wins": s["wins"], "losses": s["losses"],
            "win_rate": s["win_rate"], "net_pnl": s["net_pnl"], "expectancy": s["expectancy"],
            "profit_factor": s["profit_factor"], "avg_r": s["avg_r"], "total_r": s["total_r"],
            "avg_win": s["avg_win"], "avg_loss": s["avg_loss"],
        })
    ordered_keys = ("weekday", "hour", "month", "holding", "rating", "rules")
    if key == "session":
        from .sessions import SESSIONS
        rank = {v: i for i, v in enumerate(SESSIONS[k] for k in SESSION_ORDER)}
        rows.sort(key=lambda r: rank.get(r["key"], 99))
    elif key in ordered_keys:
        rows.sort(key=lambda r: r["key"])
    else:
        rows.sort(key=lambda r: (-r["net_pnl"], r["key"]))
    return rows


def full_stats(trades: list[dict], groups: Iterable[str] = ("strategy", "symbol", "direction",
                                                          "weekday", "hour", "mistake", "tag"),
               starting_balance: float | None = None, unit: str = "money") -> dict:
    no_r = sum(1 for t in trades if t["status"] == "closed" and t.get("r_multiple") is None)
    if unit == "r":
        trades, starting_balance = as_r(trades), None
    return {
        "unit": unit,
        "summary": summarize(trades, starting_balance) | {"closed_without_r": no_r},
        "groups": {g: {"title": GROUPINGS[g][0], "rows": group_by(trades, g)} for g in groups},
    }
