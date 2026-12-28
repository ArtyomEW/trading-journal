"""Локальный вероятностный классификатор. Источник обучения — сам журнал."""
from __future__ import annotations

import json
import math
import sqlite3
from collections import Counter, defaultdict
from datetime import datetime

from .sessions import SESSIONS, session_of

OUTCOMES = ("W", "L", "D")
MIN_HISTORY = 20
PRIOR_WEIGHT = 16
MODEL = "categorical-v1"


def outcome(t: dict) -> str | None:
    if t["status"] != "closed":
        return None
    for key in ("pnl", "r_multiple"):
        value = t.get(key)
        if value is not None and math.isfinite(value):
            return "W" if value > 0 else "L" if value < 0 else "D"
    if t.get("imported_outcome") in OUTCOMES:
        return t["imported_outcome"]
    return None


def features(t: dict) -> dict[str, str]:
    """Белый список. В частности, теги из Airtable содержат сам ответ W/L/D."""
    session = t.get("imported_session") or session_of(t["opened_at"])[0]
    values = {
        "symbol": t["symbol"].upper().replace("/", "").strip(),
        "direction": t["direction"].capitalize(),
        "strategy": " ".join((t.get("strategy") or "").split()),
        "timeframe": (t.get("timeframe") or "").strip().upper(),
        "session": SESSIONS.get(session, ""),
    }
    entry, stop, target = (t.get(k) for k in ("entry_price", "stop_loss", "take_profit"))
    if None not in (entry, stop, target):
        sign = 1 if t["direction"] == "long" else -1
        risk, reward = sign * (entry - stop), sign * (target - entry)
        if risk > 0 and reward > 0:
            rr = round(reward / risk, 6)
            values["rr"] = "до 1R" if rr < 1 else "1–2R" if rr < 2 else "2–3R" if rr < 3 else "от 3R"
    return {k: v for k, v in values.items() if v}


def _keys(values):
    return [(k, v.casefold()) for k, v in values.items()]


class Classifier:
    """Наивный Байес со сглаживанием условных частот к общему распределению."""

    def __init__(self):
        self.n = 0
        self.totals = Counter()
        self.groups = defaultdict(Counter)

    def learn(self, values: dict, label: str):
        self.n += 1
        self.totals[label] += 1
        for key in _keys(values):
            self.groups[key][label] += 1

    def baseline(self):
        return {k: (self.totals[k] + 0.5) / (self.n + 1.5) for k in OUTCOMES}

    def predict(self, values: dict):
        if self.n < MIN_HISTORY:
            return None
        base = self.baseline()
        weights = base.copy()
        for key in _keys(values):
            counts = self.groups.get(key)
            if not counts:
                continue
            # Общий знаменатель P(признак) сокращается при нормировке.
            # Половинный вес снижает двойной учёт зависимых признаков.
            for k in OUTCOMES:
                weights[k] *= math.sqrt(1 + counts[k] / (PRIOR_WEIGHT * base[k]))
        total = sum(weights.values())
        return {k: v / total for k, v in weights.items()}


def _examples(conn: sqlite3.Connection, cutoff: str, exclude: int | None):
    # Даже для импорта без времени выхода однодневные сделки не видят ответы друг друга.
    rows = conn.execute("""
        SELECT id, symbol, direction, strategy, timeframe, opened_at, closed_at,
               entry_price, stop_loss, take_profit, imported_session, imported_outcome,
               status, pnl, r_multiple
        FROM trades t WHERE status='closed' AND opened_at < ? AND id != ?
          AND NOT EXISTS (SELECT 1 FROM trade_labels l WHERE l.trade_id=t.id
                          AND l.kind='tag' AND ulower(l.label)='демо')
        ORDER BY opened_at, id
    """, (cutoff, exclude or -1))
    for row in rows:
        t = dict(row)
        y = outcome(t)
        known = t["closed_at"] or t["opened_at"][:10] + "T23:59"
        if y and t["opened_at"] <= known < cutoff:
            yield t["opened_at"], known, features(t), y, not t["closed_at"]


def _score(pairs: list, history=False):
    """Бинарная ошибка Брайера для события «прибыль», рядом тот же тест для базы."""
    if not pairs:
        return {"n": 0}
    model = base = 0.
    curve = []
    step = max(1, len(pairs) // 100)
    for i, (p, b, y) in enumerate(pairs, 1):
        win = int(y == "W")
        model += (win - p) ** 2
        base += (win - b) ** 2
        if history and (i % step == 0 or i == len(pairs)):
            curve.append([i, model / i, base / i])
    return {"n": len(pairs), "model": model / len(pairs), "base": base / len(pairs), "curve": curve}


def forecast(conn, t: dict, *, exclude=None, evaluate=False, now=None) -> dict:
    """Каждый прогноз заново воспроизводит обучение вплоть до выбранного входа.

    Изменённые и удалённые сделки автоматически учитываются без второго хранилища весов.
    """
    now = now or datetime.now().isoformat(timespec="seconds")
    cutoff = min(t["opened_at"], now)
    data = list(_examples(conn, cutoff, exclude))
    # Входы и закрытия могут идти в разном порядке. Сначала прогноз, затем
    # обучение только по тем исходам, которые уже доступны к очередному входу.
    available = sorted(data, key=lambda row: row[1])
    model = Classifier()
    scores = []

    def advance(before):
        while model.n < len(available) and available[model.n][1] < before:
            _, _, x, y, _ = available[model.n]
            model.learn(x, y)

    if evaluate:
        for opened, _, x, y, _ in data:
            advance(opened)
            p = model.predict(x)
            if p is not None:
                scores.append((p["W"], model.baseline()["W"], y))
    advance(cutoff)
    values = features(t)
    factors = []
    for key, name in _keys(values):
        counts = model.groups.get((key, name), Counter())
        factors.append({"key": key, "value": values[key], "n": sum(counts.values()), "wins": counts["W"]})
    selected = set(_keys(values))
    exact = sum(selected.issubset(_keys(row[2])) for row in data)
    result = {
        "version": MODEL, "cutoff": cutoff, "n": model.n, "minimum": MIN_HISTORY,
        "unknown_close": sum(row[4] for row in data), "exact": exact, "factors": factors,
        "counts": {k: model.totals[k] for k in OUTCOMES}, "probabilities": model.predict(values),
        "baseline": model.baseline() if model.n else None,
    }
    if evaluate:
        result["history"] = _score(scores, history=True)
    return result


def capture(conn, trade_id, t, now):
    """В той же транзакции, что и первое сохранение открытой позиции."""
    if t["status"] != "open" or any(tag.casefold() == "демо" for tag in t["tags"]):
        return
    prediction = forecast(conn, t, exclude=trade_id, now=now)
    if prediction["probabilities"]:
        conn.execute("INSERT INTO trade_forecasts (trade_id, captured_at, prediction) VALUES (?,?,?)",
                     (trade_id, now, json.dumps(prediction, ensure_ascii=False)))


def for_trade(conn, t):
    row = conn.execute("SELECT captured_at, prediction FROM trade_forecasts WHERE trade_id=?", (t["id"],)).fetchone()
    if row:
        return {**json.loads(row["prediction"]), "captured_at": row["captured_at"], "actual": outcome(t)}
    return {**forecast(conn, t, exclude=t["id"]), "captured_at": None, "actual": outcome(t)}


def record(conn):
    """Только сохранённые прогнозы. Исторический пересчёт сюда попасть не может."""
    rows = conn.execute("""
        SELECT f.*, t.status, t.closed_at, t.pnl, t.r_multiple, t.imported_outcome
        FROM trade_forecasts f JOIN trades t ON t.id=f.trade_id
        WHERE NOT EXISTS (SELECT 1 FROM trade_labels l WHERE l.trade_id=t.id
                          AND l.kind='tag' AND ulower(l.label)='демо')
        ORDER BY f.captured_at DESC, f.trade_id DESC
    """)
    recent, pairs = [], []
    now = datetime.now().isoformat(timespec="seconds")
    n = 0
    for row in rows:
        n += 1
        d = json.loads(row["prediction"])
        y = outcome(dict(row))
        p = d["probabilities"]["W"]
        # Не приписываем успехи задним числом при внесении старой даты закрытия.
        valid = bool(y and row["closed_at"] and row["captured_at"][:16] < row["closed_at"] <= now)
        if valid:
            pairs.append((p, d["baseline"]["W"], y))
        if len(recent) < 6:
            values = {f["key"]: f["value"] for f in d["factors"]}
            recent.append({"id": row["trade_id"], "symbol": values["symbol"], "direction": values["direction"],
                           "captured_at": row["captured_at"], "probability": p, "actual": y,
                           "status": row["status"], "scored": valid})
    return {"n": n, "recent": recent, "score": _score(pairs)}
