"""Работа со сделками: валидация, расчёт PnL/R, CRUD, фильтры, скриншоты."""
from __future__ import annotations

import json
import re
import sqlite3
import uuid
from dataclasses import dataclass, fields
from datetime import datetime
from pathlib import Path
from typing import Any, Iterable

from . import config, forecast
from .sessions import SESSIONS, session_of

TEXT_FIELDS = (
    "symbol", "market", "account", "strategy", "timeframe",
    "setup", "exit_reason", "emotions", "lessons", "notes",
)
NUMBER_FIELDS = (
    "entry_price", "exit_price", "quantity", "stop_loss", "take_profit",
    "fees", "pnl", "risk_amount",
)
DATE_FIELDS = ("opened_at", "closed_at")
EDITABLE_FIELDS = TEXT_FIELDS + NUMBER_FIELDS + DATE_FIELDS + (
    "direction", "status", "rating", "followed_plan", "tags", "mistakes",
    "rules_checked", "rules_total",
)

DIRECTION_ALIASES = {
    "long": "long", "buy": "long", "лонг": "long", "покупка": "long", "l": "long",
    "short": "short", "sell": "short", "шорт": "short", "продажа": "short", "s": "short",
}
STATUS_ALIASES = {
    "closed": "closed", "закрыта": "closed", "закрыт": "closed",
    "open": "open", "открыта": "open", "открыт": "open",
}
IMAGE_TYPES = {
    "image/png": "png", "image/jpeg": "jpg", "image/jpg": "jpg",
    "image/webp": "webp", "image/gif": "gif",
}
SHOT_KINDS = ("entry", "exit", "other")


class ValidationError(ValueError):
    """Ошибка во входных данных сделки (сообщение показывается пользователю)."""


# --------------------------------------------------------------------------- #
# Разбор значений
# --------------------------------------------------------------------------- #
def _now() -> str:
    return datetime.now().strftime("%Y-%m-%dT%H:%M:%S")


def parse_number(value: Any, name: str) -> float | None:
    if value is None:
        return None
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return float(value)
    text = str(value).strip().replace(" ", "").replace(" ", "").replace(",", ".")
    if text == "":
        return None
    try:
        return float(text)
    except ValueError:
        raise ValidationError(f"Поле «{name}»: «{value}» — не число") from None


_DT_FORMATS = ("%Y-%m-%dT%H:%M:%S", "%Y-%m-%dT%H:%M", "%Y-%m-%d %H:%M:%S",
               "%Y-%m-%d %H:%M", "%Y-%m-%d", "%d.%m.%Y %H:%M", "%d.%m.%Y")


def parse_datetime(value: Any, name: str) -> str | None:
    """Привести дату к виду ``YYYY-MM-DDTHH:MM`` (локальное время)."""
    if value is None or str(value).strip() == "":
        return None
    text = str(value).strip()
    text = re.sub(r"(\.\d+)?(Z|[+-]\d\d:?\d\d)?$", "", text)  # отбросить мс и зону
    for fmt in _DT_FORMATS:
        try:
            return datetime.strptime(text, fmt).strftime("%Y-%m-%dT%H:%M")
        except ValueError:
            continue
    raise ValidationError(f"Поле «{name}»: не понимаю дату «{value}» (нужно ГГГГ-ММ-ДД ЧЧ:ММ)")


def parse_labels(value: Any) -> list[str]:
    if value is None:
        return []
    items: Iterable[str]
    if isinstance(value, str):
        items = re.split(r"[,;\n]", value)
    else:
        items = (str(v) for v in value)
    seen: dict[str, None] = {}
    for item in items:
        label = " ".join(item.strip().lstrip("#").split())
        if label and label.lower() not in (k.lower() for k in seen):
            seen[label] = None
    return list(seen)


def parse_bool(value: Any) -> int | None:
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        return int(value)
    text = str(value).strip().lower()
    if text in ("1", "true", "yes", "да", "y", "д", "+"):
        return 1
    if text in ("0", "false", "no", "нет", "n", "н", "-"):
        return 0
    raise ValidationError(f"«Следовал плану»: ожидаю да/нет, получено «{value}»")


# --------------------------------------------------------------------------- #
# Нормализация и расчёт
# --------------------------------------------------------------------------- #
def compute_pnl(t: dict) -> float | None:
    """PnL = (выход − вход) × объём × направление − комиссии."""
    if t["status"] != "closed":
        return None
    e, x, q = t.get("entry_price"), t.get("exit_price"), t.get("quantity")
    if e is not None and x is not None and e == x:  # выход по безубытку — 0 даже без объёма
        return round(-(t.get("fees") or 0.0), 8)
    if e is None or x is None or q is None:
        return None
    sign = 1 if t["direction"] == "long" else -1
    return round((x - e) * q * sign - (t.get("fees") or 0.0), 8)


def effective_risk(t: dict) -> float | None:
    """Риск в деньгах: указанный вручную или |вход − стоп| × объём."""
    if t.get("risk_amount"):
        return abs(t["risk_amount"])
    e, s, q = t.get("entry_price"), t.get("stop_loss"), t.get("quantity")
    if e is not None and s is not None and q:
        risk = abs(e - s) * abs(q)
        return risk or None
    return None


def normalize(data: dict, *, original: dict | None = None) -> dict:
    """Проверить и привести входные данные к виду для записи в базу."""
    t: dict[str, Any] = {}
    for f in TEXT_FIELDS:
        v = data.get(f)
        t[f] = str(v).strip() if v is not None and str(v).strip() != "" else None
    if not t["symbol"]:
        raise ValidationError("Укажите инструмент (тикер)")
    t["symbol"] = t["symbol"].upper()

    direction = str(data.get("direction") or "").strip().lower()
    if direction not in DIRECTION_ALIASES:
        raise ValidationError("Направление должно быть long или short")
    t["direction"] = DIRECTION_ALIASES[direction]

    for f in NUMBER_FIELDS:
        t[f] = parse_number(data.get(f), f)
    t["fees"] = t["fees"] or 0.0
    if t["quantity"] is not None and t["quantity"] < 0:
        raise ValidationError("Объём не может быть отрицательным")

    for f in DATE_FIELDS:
        t[f] = parse_datetime(data.get(f), f)
    if not t["opened_at"]:
        raise ValidationError("Укажите время открытия сделки")

    status = str(data.get("status") or "").strip().lower()
    if not status:
        status = "closed" if t["closed_at"] or t["exit_price"] is not None or t["pnl"] is not None else "open"
    if status not in STATUS_ALIASES:
        raise ValidationError("Статус должен быть open или closed")
    t["status"] = STATUS_ALIASES[status]

    if t["status"] == "closed":
        if not t["closed_at"] and not (original and original.get("imported_outcome")):
            raise ValidationError("Для закрытой сделки укажите время закрытия")
        if t["closed_at"] and t["closed_at"] < t["opened_at"]:
            raise ValidationError("Время закрытия раньше времени открытия")

    rating = data.get("rating")
    if rating in (None, "", 0, "0"):
        t["rating"] = None
    else:
        try:
            t["rating"] = int(rating)
        except (TypeError, ValueError):
            raise ValidationError("Оценка — целое число от 1 до 5") from None
        if not 1 <= t["rating"] <= 5:
            raise ValidationError("Оценка — целое число от 1 до 5")
    t["followed_plan"] = parse_bool(data.get("followed_plan"))

    # Для расчётного выхода первичен исходный R. Ввод другой цены отменяет оценку.
    t["exit_estimated"] = 0
    if (original and original.get("exit_estimated") and t["status"] == "closed"
            and t["exit_price"] == original.get("exit_price")
            and original.get("imported_r") is not None):
        t["exit_price"] = estimate_exit(t, original["imported_r"])
        t["exit_estimated"] = int(t["exit_price"] is not None)

    # PnL: если задан вручную — берём его, иначе считаем по ценам
    t["pnl_manual"] = 1 if t["pnl"] is not None else 0
    if t["status"] == "closed" and t["pnl"] is None and not t["exit_estimated"]:
        t["pnl"] = compute_pnl(t)
    if t["status"] == "open":
        t["pnl"], t["pnl_manual"] = None, 0
    t["r_multiple"] = compute_r(t)
    if original and t["status"] == "closed" and (t["r_multiple"] is None or t["exit_estimated"]):
        t["r_multiple"] = original.get("imported_r")

    t["tags"] = parse_labels(data.get("tags"))
    t["mistakes"] = parse_labels(data.get("mistakes"))

    # Чек-лист правил стратегии: какие правила выполнены и сколько их было всего
    checked = data.get("rules_checked")
    if isinstance(checked, str) and checked.strip().startswith("["):
        checked = json.loads(checked)
    total = data.get("rules_total")
    if checked is None and total in (None, ""):
        t["rules_checked"], t["rules_total"] = None, None
    else:
        items = parse_labels(checked) if checked is not None else []
        try:
            total = int(total) if total not in (None, "") else len(items)
        except (TypeError, ValueError):
            raise ValidationError("rules_total — целое число") from None
        total = max(total, len(items))
        t["rules_checked"] = json.dumps(items, ensure_ascii=False) if total else None
        t["rules_total"] = total or None
    return t


# --------------------------------------------------------------------------- #
# CRUD
# --------------------------------------------------------------------------- #
_COLUMNS = TEXT_FIELDS + NUMBER_FIELDS + DATE_FIELDS + (
    "direction", "status", "rating", "followed_plan", "pnl_manual", "r_multiple", "exit_estimated",
    "rules_checked", "rules_total",
)


def _write_labels(conn: sqlite3.Connection, trade_id: int, t: dict) -> None:
    conn.execute("DELETE FROM trade_labels WHERE trade_id = ?", (trade_id,))
    rows = [(trade_id, "tag", x) for x in t["tags"]] + [(trade_id, "mistake", x) for x in t["mistakes"]]
    conn.executemany("INSERT INTO trade_labels (trade_id, kind, label) VALUES (?, ?, ?)", rows)


def _canonicalize(conn: sqlite3.Connection, t: dict) -> dict:
    """«пробой уровня» → «Пробой уровня»: одно написание стратегии/счёта, иначе статистика дробится."""
    sources = {
        "strategy": ("SELECT name FROM strategies WHERE ulower(name) = ulower(?)",
                     "SELECT strategy FROM trades WHERE ulower(strategy) = ulower(?) GROUP BY strategy ORDER BY COUNT(*) DESC"),
        "account": ("SELECT name FROM accounts WHERE ulower(name) = ulower(?)",
                    "SELECT account FROM trades WHERE ulower(account) = ulower(?) GROUP BY account ORDER BY COUNT(*) DESC"),
        "market": ("SELECT market FROM trades WHERE ulower(market) = ulower(?) GROUP BY market ORDER BY COUNT(*) DESC",),
        "timeframe": ("SELECT timeframe FROM trades WHERE ulower(timeframe) = ulower(?) GROUP BY timeframe ORDER BY COUNT(*) DESC",),
    }
    for field, queries in sources.items():
        if t.get(field):
            for q in queries:
                row = conn.execute(q, (t[field],)).fetchone()
                if row:
                    t[field] = row[0]
                    break
    return t


def create_trade(conn: sqlite3.Connection, data: dict) -> int:
    t = _canonicalize(conn, normalize(data))
    now = _now()
    cols = list(_COLUMNS) + ["created_at", "updated_at"]
    values = [t[c] for c in _COLUMNS] + [now, now]
    with conn:
        cur = conn.execute(
            f"INSERT INTO trades ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))})", values
        )
        trade_id = int(cur.lastrowid)
        _write_labels(conn, trade_id, t)
        forecast.capture(conn, trade_id, t, now)
    return trade_id


def estimate_exit(t: dict, result_r: float) -> float | None:
    """Цена по исходному R без допущений об объёме или комиссиях."""
    entry, stop = t.get("entry_price"), t.get("stop_loss")
    if entry is None or stop is None or entry == stop:
        return None
    sign = 1 if t["direction"] == "long" else -1
    return round(entry + sign * abs(entry - stop) * result_r, 8)


def compute_r(t: dict) -> float | None:
    """Результат в R (во сколько раз прибыль/убыток больше риска).

    1) Есть PnL в деньгах и риск в деньгах → PnL / риск (учитывает комиссии).
    2) Иначе — по ценам, объём не нужен: (выход − вход) × направление / |вход − стоп|.
    """
    if t.get("status") != "closed":
        return None
    risk = effective_risk(t)
    if t.get("pnl") is not None and risk:
        return round(t["pnl"] / risk, 4)
    e, x, s = t.get("entry_price"), t.get("exit_price"), t.get("stop_loss")
    if e is not None and x is not None and s is not None and e != s:
        sign = 1 if t["direction"] == "long" else -1
        return round((x - e) * sign / abs(e - s), 4)
    return None


def recompute_all(conn: sqlite3.Connection) -> int:
    """Пересчитать PnL и R всех сделок по текущим формулам (не меняя время правки). Возвращает число изменённых."""
    changed = 0
    for row in conn.execute("SELECT id FROM trades").fetchall():
        cur = get_trade(conn, row["id"])
        merged = {k: cur.get(k) for k in EDITABLE_FIELDS}
        if not cur["pnl_manual"]:
            merged["pnl"] = None
        try:
            t = normalize(merged, original=cur)
        except ValidationError:
            continue
        if (t["pnl"], t["r_multiple"]) != (cur["pnl"], cur["r_multiple"]):
            with conn:
                conn.execute("UPDATE trades SET pnl = ?, r_multiple = ? WHERE id = ?", (t["pnl"], t["r_multiple"], row["id"]))
            changed += 1
    return changed


def update_trade(conn: sqlite3.Connection, trade_id: int, data: dict) -> None:
    """Частичное обновление: поля, которых нет в ``data``, остаются прежними."""
    current = get_trade(conn, trade_id)
    if current is None:
        raise KeyError(trade_id)
    merged = {k: current.get(k) for k in EDITABLE_FIELDS}
    if not current["pnl_manual"]:
        merged["pnl"] = None  # авто-PnL пересчитывается заново
    merged.update({k: v for k, v in data.items() if k in EDITABLE_FIELDS})
    t = _canonicalize(conn, normalize(merged, original=current))
    sets = ", ".join(f"{c} = ?" for c in _COLUMNS)
    with conn:
        conn.execute(
            f"UPDATE trades SET {sets}, updated_at = ? WHERE id = ?",
            [t[c] for c in _COLUMNS] + [_now(), trade_id],
        )
        _write_labels(conn, trade_id, t)


def delete_by_tag(conn: sqlite3.Connection, tag: str) -> int:
    """Удалить все сделки с тегом (например, демо-сделки). Возвращает количество."""
    ids = [r[0] for r in conn.execute("SELECT trade_id FROM trade_labels WHERE kind = 'tag' AND ulower(label) = ulower(?)", (tag,))]
    return sum(1 for i in ids if delete_trade(conn, i))


def delete_trade(conn: sqlite3.Connection, trade_id: int) -> bool:
    shots = conn.execute("SELECT filename FROM screenshots WHERE trade_id = ?", (trade_id,)).fetchall()
    with conn:
        cur = conn.execute("DELETE FROM trades WHERE id = ?", (trade_id,))
    for row in shots:
        (config.SHOTS_DIR / row["filename"]).unlink(missing_ok=True)
    return cur.rowcount > 0


def _labels_for(conn: sqlite3.Connection, ids: list[int]) -> dict[int, dict[str, list[str]]]:
    out: dict[int, dict[str, list[str]]] = {i: {"tags": [], "mistakes": []} for i in ids}
    if not ids:
        return out
    q = f"SELECT trade_id, kind, label FROM trade_labels WHERE trade_id IN ({','.join('?' * len(ids))}) ORDER BY rowid"
    for row in conn.execute(q, ids):
        out[row["trade_id"]]["tags" if row["kind"] == "tag" else "mistakes"].append(row["label"])
    return out


def _shots_for(conn: sqlite3.Connection, ids: list[int]) -> dict[int, list[dict]]:
    out: dict[int, list[dict]] = {i: [] for i in ids}
    if not ids:
        return out
    q = f"SELECT * FROM screenshots WHERE trade_id IN ({','.join('?' * len(ids))}) ORDER BY id"
    for row in conn.execute(q, ids):
        out[row["trade_id"]].append(screenshot_dict(row))
    return out


def screenshot_dict(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "trade_id": row["trade_id"],
        "filename": row["filename"],
        "kind": row["kind"],
        "caption": row["caption"],
        "url": f"/shots/{row['filename']}",
        "path": str(config.SHOTS_DIR / row["filename"]),
        "created_at": row["created_at"],
    }


def _enrich(conn: sqlite3.Connection, rows: list[sqlite3.Row]) -> list[dict]:
    trades = [dict(r) for r in rows]
    ids = [t["id"] for t in trades]
    labels, shots = _labels_for(conn, ids), _shots_for(conn, ids)
    # Порядковый номер сделки в журнале (№1 — самая ранняя по времени входа). id в базе после удалений
    # идёт с пропусками, поэтому пользователю показываем именно этот номер.
    seq = dict(conn.execute("SELECT id, ROW_NUMBER() OVER (ORDER BY opened_at, id) FROM trades").fetchall()) if ids else {}
    for t in trades:
        t["no"] = seq.get(t["id"])
        t.update(labels[t["id"]])
        t["screenshots"] = shots[t["id"]]
        t["holding_minutes"] = holding_minutes(t)
        if t.get("imported_session") in SESSIONS:
            t["session_key"] = t["imported_session"]
            t["session"] = SESSIONS[t["session_key"]]
        else:
            t["session_key"], t["session"] = session_of(t.get("opened_at"))
        t["risk"] = effective_risk(t)  # указанный риск или |вход − стоп| × объём
        t["rules_checked"] = json.loads(t["rules_checked"]) if t.get("rules_checked") else []
        t["rules_pct"] = (round(len(t["rules_checked"]) / t["rules_total"] * 100, 1)
                          if t.get("rules_total") else None)
    return trades


def holding_minutes(t: dict) -> float | None:
    if not t.get("opened_at") or not t.get("closed_at"):
        return None
    a = datetime.fromisoformat(t["opened_at"])
    b = datetime.fromisoformat(t["closed_at"])
    return (b - a).total_seconds() / 60


def get_trade(conn: sqlite3.Connection, trade_id: int) -> dict | None:
    row = conn.execute("SELECT * FROM trades WHERE id = ?", (trade_id,)).fetchone()
    return _enrich(conn, [row])[0] if row else None


# --------------------------------------------------------------------------- #
# Фильтры
# --------------------------------------------------------------------------- #
@dataclass
class Filters:
    date_from: str | None = None   # ГГГГ-ММ-ДД, включительно
    date_to: str | None = None     # ГГГГ-ММ-ДД, включительно
    date_field: str = "trade"      # trade (закрытие, а для открытых — открытие) | opened | closed
    symbol: str | None = None
    strategy: str | None = None
    direction: str | None = None
    market: str | None = None
    account: str | None = None
    timeframe: str | None = None
    status: str | None = None
    tag: str | None = None
    mistake: str | None = None
    result: str | None = None      # win | loss | breakeven
    q: str | None = None           # поиск по тексту
    session: str | None = None     # asia | asia_london | london | london_newyork | newyork | off | weekend
    ids: list[int] | None = None

    @classmethod
    def from_mapping(cls, data: dict) -> "Filters":
        names = {f.name for f in fields(cls)}
        clean = {}
        for k, v in data.items():
            if k not in names or v in (None, "", []):
                continue
            if isinstance(v, list) and k != "ids":
                v = v[0]
            clean[k] = v
        if "ids" in clean and isinstance(clean["ids"], str):
            clean["ids"] = [int(x) for x in re.split(r"[,\s]+", clean["ids"]) if x]
        f = cls(**clean)
        for d in ("date_from", "date_to"):
            v = getattr(f, d)
            if v:
                parsed = parse_datetime(v, d)
                setattr(f, d, parsed[:10] if parsed else None)
        if f.direction:
            f.direction = DIRECTION_ALIASES.get(f.direction.lower(), f.direction)
        if f.status:
            f.status = STATUS_ALIASES.get(f.status.lower(), f.status)
        return f

    def describe(self) -> str:
        parts = []
        if self.date_from or self.date_to:
            parts.append(f"период {self.date_from or '…'} — {self.date_to or '…'}")
        for name, label in (("symbol", "инструмент"), ("strategy", "стратегия"),
                            ("direction", "направление"), ("market", "рынок"),
                            ("account", "счёт"), ("timeframe", "таймфрейм"),
                            ("status", "статус"), ("tag", "тег"), ("mistake", "ошибка"),
                            ("result", "результат"), ("q", "поиск"), ("session", "сессия")):
            v = getattr(self, name)
            if v:
                parts.append(f"{label}: {v}")
        if self.ids:
            parts.append(f"сделки #{', #'.join(map(str, self.ids))}")
        return "; ".join(parts) or "все сделки"


def _date_expr(field: str) -> str:
    return {
        "opened": "t.opened_at",
        "closed": "t.closed_at",
    }.get(field, "COALESCE(t.closed_at, t.opened_at)")


def list_trades(conn: sqlite3.Connection, filters: Filters | None = None,
                order: str = "desc", limit: int | None = None) -> list[dict]:
    f = filters or Filters()
    where, args = [], []
    date_expr = _date_expr(f.date_field)
    if f.date_from:
        where.append(f"substr({date_expr}, 1, 10) >= ?"); args.append(f.date_from)
    if f.date_to:
        where.append(f"substr({date_expr}, 1, 10) <= ?"); args.append(f.date_to)
    for col in ("symbol", "strategy", "market", "account", "timeframe"):
        v = getattr(f, col)
        if v:
            where.append(f"ulower(t.{col}) = ulower(?)"); args.append(v)
    if f.direction:
        where.append("t.direction = ?"); args.append(f.direction)
    if f.status:
        where.append("t.status = ?"); args.append(f.status)
    for kind, v in (("tag", f.tag), ("mistake", f.mistake)):
        if v:
            where.append("EXISTS (SELECT 1 FROM trade_labels l WHERE l.trade_id = t.id "
                         "AND l.kind = ? AND ulower(l.label) = ulower(?))")
            args += [kind, v]
    if f.result in ("win", "loss", "breakeven"):
        op = {"win": ">", "loss": "<", "breakeven": "="}[f.result]
        where.append("t.status = 'closed' AND COALESCE(t.pnl, t.r_multiple, "
                     f"CASE t.imported_outcome WHEN 'W' THEN 1 WHEN 'L' THEN -1 WHEN 'D' THEN 0 END) {op} 0")
    if f.q:
        cols = ("symbol", "strategy", "setup", "exit_reason", "emotions", "lessons", "notes")
        like = " OR ".join(f"ulower(t.{c}) LIKE ?" for c in cols)
        where.append(f"({like} OR EXISTS (SELECT 1 FROM trade_labels l WHERE l.trade_id = t.id AND ulower(l.label) LIKE ?))")
        args += [f"%{f.q.casefold()}%"] * (len(cols) + 1)
    if f.ids:
        where.append(f"t.id IN ({','.join('?' * len(f.ids))})"); args += list(f.ids)

    sql = "SELECT t.* FROM trades t"
    if where:
        sql += " WHERE " + " AND ".join(where)
    direction = "ASC" if order == "asc" else "DESC"
    sql += f" ORDER BY {date_expr} {direction}, t.id {direction}"
    if limit and not f.session:
        sql += f" LIMIT {int(limit)}"
    trades = _enrich(conn, conn.execute(sql, args).fetchall())
    if f.session:  # сессия вычисляется по времени входа, фильтруем после выборки
        trades = [t for t in trades if t["session_key"] == f.session]
        trades = trades[:limit] if limit else trades
    return trades


def meta(conn: sqlite3.Connection) -> dict:
    """Уже использованные значения — для автодополнения в форме."""
    def distinct(col: str) -> list[str]:
        rows = conn.execute(
            f"SELECT {col} v, COUNT(*) n FROM trades WHERE {col} IS NOT NULL AND {col} <> '' "
            f"GROUP BY {col} ORDER BY n DESC, v"
        )
        return [r["v"] for r in rows]

    def labels(kind: str) -> list[str]:
        rows = conn.execute(
            "SELECT label, COUNT(*) n FROM trade_labels WHERE kind = ? GROUP BY label ORDER BY n DESC, label",
            (kind,),
        )
        return [r["label"] for r in rows]

    span = conn.execute(
        "SELECT MIN(substr(opened_at,1,10)) a, MAX(substr(COALESCE(closed_at, opened_at),1,10)) b, "
        "COUNT(*) n FROM trades"
    ).fetchone()
    used = distinct("strategy")
    playbook = [r["name"] for r in conn.execute("SELECT name FROM strategies WHERE active = 1 ORDER BY name")]
    accounts = [r["name"] for r in conn.execute("SELECT name FROM accounts ORDER BY name")]
    used_accounts = distinct("account")
    return {
        "symbols": distinct("symbol"),
        "strategies": used + [n for n in playbook if n.casefold() not in {u.casefold() for u in used}],
        "markets": distinct("market"),
        "accounts": accounts + [a for a in used_accounts if a.casefold() not in {x.casefold() for x in accounts}],
        "timeframes": distinct("timeframe"), "tags": labels("tag"), "mistakes": labels("mistake"),
        "first_date": span["a"], "last_date": span["b"], "count": span["n"],
        "demo_count": conn.execute("SELECT COUNT(*) FROM trade_labels WHERE kind = 'tag' AND ulower(label) = 'демо'").fetchone()[0],
    }


# --------------------------------------------------------------------------- #
# Скриншоты
# --------------------------------------------------------------------------- #
def _detect_image(data: bytes) -> str | None:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if data.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "gif"
    return None


def add_screenshot(conn: sqlite3.Connection, trade_id: int, data: bytes,
                   kind: str = "other", caption: str | None = None) -> dict:
    if conn.execute("SELECT 1 FROM trades WHERE id = ?", (trade_id,)).fetchone() is None:
        raise KeyError(trade_id)
    if len(data) > config.MAX_UPLOAD_BYTES:
        raise ValidationError("Файл слишком большой (максимум 30 МБ)")
    ext = _detect_image(data)
    if ext is None:
        raise ValidationError("Поддерживаются только изображения PNG, JPG, WEBP, GIF")
    kind = kind if kind in SHOT_KINDS else "other"
    config.ensure_dirs()
    filename = f"trade{trade_id}_{datetime.now():%Y%m%d%H%M%S}_{uuid.uuid4().hex[:6]}.{ext}"
    (config.SHOTS_DIR / filename).write_bytes(data)
    with conn:
        cur = conn.execute(
            "INSERT INTO screenshots (trade_id, filename, kind, caption, created_at) VALUES (?, ?, ?, ?, ?)",
            (trade_id, filename, kind, (caption or "").strip() or None, _now()),
        )
    return screenshot_dict(conn.execute("SELECT * FROM screenshots WHERE id = ?", (cur.lastrowid,)).fetchone())


def add_screenshot_file(conn: sqlite3.Connection, trade_id: int, path: Path,
                        kind: str = "other", caption: str | None = None) -> dict:
    return add_screenshot(conn, trade_id, Path(path).read_bytes(), kind, caption)


def update_screenshot(conn: sqlite3.Connection, shot_id: int, kind: str | None, caption: str | None) -> None:
    row = conn.execute("SELECT * FROM screenshots WHERE id = ?", (shot_id,)).fetchone()
    if row is None:
        raise KeyError(shot_id)
    with conn:
        conn.execute(
            "UPDATE screenshots SET kind = ?, caption = ? WHERE id = ?",
            (kind if kind in SHOT_KINDS else row["kind"],
             (caption or "").strip() or None if caption is not None else row["caption"], shot_id),
        )


def delete_screenshot(conn: sqlite3.Connection, shot_id: int) -> bool:
    row = conn.execute("SELECT filename FROM screenshots WHERE id = ?", (shot_id,)).fetchone()
    if row is None:
        return False
    with conn:
        conn.execute("DELETE FROM screenshots WHERE id = ?", (shot_id,))
    (config.SHOTS_DIR / row["filename"]).unlink(missing_ok=True)
    return True


# --------------------------------------------------------------------------- #
# Счета (начальный баланс — для доходности в % и риска в % от депозита)
# --------------------------------------------------------------------------- #
def list_accounts(conn: sqlite3.Connection) -> list[dict]:
    rows = conn.execute("""
        SELECT a.*, COALESCE(SUM(t.pnl), 0) AS realized_pnl, COUNT(t.id) AS trades
        FROM accounts a
        LEFT JOIN trades t ON ulower(t.account) = ulower(a.name) AND t.status = 'closed'
        GROUP BY a.name ORDER BY a.name""").fetchall()
    out = []
    for r in rows:
        d = dict(r)
        d["balance"] = round(d["starting_balance"] + d["realized_pnl"], 8)
        out.append(d)
    return out


def save_account(conn: sqlite3.Connection, data: dict, old_name: str | None = None) -> dict:
    name = " ".join(str(data.get("name") or "").split())
    if not name:
        raise ValidationError("Укажите название счёта")
    balance = parse_number(data.get("starting_balance"), "Начальный баланс") or 0.0
    if balance < 0:
        raise ValidationError("Начальный баланс не может быть отрицательным")
    currency = (str(data.get("currency") or "USD").strip().upper() or "USD")[:10]
    notes = str(data.get("notes") or "").strip() or None
    with conn:
        if old_name and old_name != name:
            conn.execute("DELETE FROM accounts WHERE name = ?", (old_name,))
            conn.execute("UPDATE trades SET account = ? WHERE ulower(account) = ulower(?)", (name, old_name))
        conn.execute("""
            INSERT INTO accounts (name, currency, starting_balance, notes, created_at) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(name) DO UPDATE SET currency = excluded.currency,
                starting_balance = excluded.starting_balance, notes = excluded.notes""",
                     (name, currency, balance, notes, _now()))
    return next(a for a in list_accounts(conn) if a["name"] == name)


def delete_account(conn: sqlite3.Connection, name: str) -> bool:
    with conn:
        return conn.execute("DELETE FROM accounts WHERE name = ?", (name,)).rowcount > 0


def starting_balance(conn: sqlite3.Connection, account: str | None = None) -> tuple[float | None, str | None]:
    """Начальный баланс счёта (или сумма всех счетов) и валюта, если она одна."""
    if account:
        rows = conn.execute("SELECT starting_balance, currency FROM accounts WHERE ulower(name) = ulower(?)",
                            (account,)).fetchall()
    else:
        rows = conn.execute("SELECT starting_balance, currency FROM accounts").fetchall()
    total = sum(r["starting_balance"] for r in rows)
    currencies = {r["currency"] for r in rows}
    return (total or None), (currencies.pop() if len(currencies) == 1 else None)


# --------------------------------------------------------------------------- #
# Плейбук: стратегии с описанием и правилами входа
# --------------------------------------------------------------------------- #
def _strategy_dict(row: sqlite3.Row) -> dict:
    d = dict(row)
    d["rules"] = [x.strip() for x in (d["rules"] or "").splitlines() if x.strip()]
    return d


def list_strategies(conn: sqlite3.Connection, include_inactive: bool = True) -> list[dict]:
    where = "" if include_inactive else " WHERE active = 1"
    return [_strategy_dict(r) for r in conn.execute(f"SELECT * FROM strategies{where} ORDER BY active DESC, name")]


def get_strategy(conn: sqlite3.Connection, strategy_id: int) -> dict | None:
    row = conn.execute("SELECT * FROM strategies WHERE id = ?", (strategy_id,)).fetchone()
    return _strategy_dict(row) if row else None


def save_strategy(conn: sqlite3.Connection, data: dict, strategy_id: int | None = None) -> dict:
    name = " ".join(str(data.get("name") or "").split())
    if not name:
        raise ValidationError("Укажите название стратегии")
    rules = data.get("rules") or []
    if isinstance(rules, str):
        rules = rules.splitlines()
    rules_text = "\n".join(str(r).strip().lstrip("-•*0123456789.) ").strip()
                           for r in rules if str(r).strip()) or None
    description = str(data.get("description") or "").strip() or None
    active = 0 if data.get("active") in (0, "0", False, "false") else 1
    clash = conn.execute("SELECT id FROM strategies WHERE ulower(name) = ulower(?) AND id IS NOT ?",
                         (name, strategy_id)).fetchone()
    if clash:
        raise ValidationError(f"Стратегия «{name}» уже есть в плейбуке")
    now = _now()
    with conn:
        if strategy_id is None:
            strategy_id = conn.execute(
                "INSERT INTO strategies (name, description, rules, active, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?)", (name, description, rules_text, active, now, now)).lastrowid
        else:
            old = get_strategy(conn, strategy_id)
            if old is None:
                raise KeyError(strategy_id)
            conn.execute("UPDATE strategies SET name = ?, description = ?, rules = ?, active = ?, updated_at = ? "
                         "WHERE id = ?", (name, description, rules_text, active, now, strategy_id))
            if old["name"] != name:  # переименование — обновить и сделки
                conn.execute("UPDATE trades SET strategy = ? WHERE ulower(strategy) = ulower(?)", (name, old["name"]))
    return get_strategy(conn, int(strategy_id))


def delete_strategy(conn: sqlite3.Connection, strategy_id: int) -> bool:
    with conn:
        return conn.execute("DELETE FROM strategies WHERE id = ?", (strategy_id,)).rowcount > 0


def period_start_balance(conn: sqlite3.Connection, f: "Filters") -> tuple[float | None, str | None]:
    """Баланс на начало периода фильтра: начальный депозит + PnL закрытых сделок до ``date_from``."""
    start, currency = starting_balance(conn, f.account)
    if not start:
        return None, currency
    if f.date_from:
        sql = "SELECT COALESCE(SUM(pnl), 0) FROM trades WHERE status = 'closed' AND substr(closed_at, 1, 10) < ?"
        args: list = [f.date_from]
        if f.account:
            sql += " AND ulower(account) = ulower(?)"
            args.append(f.account)
        start += conn.execute(sql, args).fetchone()[0]
    return start, currency
