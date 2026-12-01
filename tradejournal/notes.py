"""Блокнот трейдера: заметки (рынок, идеи, конспекты книг) и библиотека книг."""
from __future__ import annotations

import sqlite3
import uuid
from datetime import datetime

from . import config
from .repository import ValidationError, _detect_image, parse_labels

CATEGORIES = {
    "market": "Рынок",
    "idea": "Идеи",
    "book": "Книги",
    "review": "Разбор / итоги",
    "psychology": "Психология",
    "other": "Другое",
}
BOOK_STATUSES = {"planned": "В планах", "reading": "Читаю", "done": "Прочитана"}


def _now() -> str:
    return datetime.now().strftime("%Y-%m-%dT%H:%M:%S")


def _int(v, name: str, lo: int | None = None, hi: int | None = None) -> int | None:
    if v is None or str(v).strip() == "":
        return None
    try:
        n = int(str(v).strip())
    except ValueError:
        raise ValidationError(f"«{name}» — целое число") from None
    if (lo is not None and n < lo) or (hi is not None and n > hi):
        raise ValidationError(f"«{name}» вне допустимого диапазона")
    return n


# --------------------------------------------------------------------------- #
# Заметки
# --------------------------------------------------------------------------- #
def _note_dict(row: sqlite3.Row) -> dict:
    d = dict(row)
    d["tags"] = parse_labels(d["tags"])
    d["pinned"] = bool(d["pinned"])
    d["category_title"] = CATEGORIES.get(d["category"], d["category"])
    return d


def list_notes(conn: sqlite3.Connection, q: str | None = None, category: str | None = None,
               book_id: int | None = None, tag: str | None = None,
               date_from: str | None = None, date_to: str | None = None, limit: int | None = None) -> list[dict]:
    sql = ("SELECT n.*, b.title AS book_title FROM notes n LEFT JOIN books b ON b.id = n.book_id WHERE 1=1")
    args: list = []
    if q:
        sql += " AND (ulower(n.title) LIKE ? OR ulower(n.body) LIKE ? OR ulower(n.tags) LIKE ? OR ulower(b.title) LIKE ?)"
        args += [f"%{q.casefold()}%"] * 4
    if category:
        sql += " AND n.category = ?"; args.append(category)
    if book_id:
        sql += " AND n.book_id = ?"; args.append(int(book_id))
    if tag:
        sql += " AND (',' || ulower(replace(n.tags, ', ', ',')) || ',') LIKE ?"; args.append(f"%,{tag.casefold()},%")
    if date_from:
        sql += " AND substr(n.created_at, 1, 10) >= ?"; args.append(date_from)
    if date_to:
        sql += " AND substr(n.created_at, 1, 10) <= ?"; args.append(date_to)
    sql += " ORDER BY n.pinned DESC, n.updated_at DESC"
    if limit:
        sql += f" LIMIT {int(limit)}"
    return [_note_dict(r) for r in conn.execute(sql, args)]


def get_note(conn: sqlite3.Connection, note_id: int) -> dict | None:
    row = conn.execute("SELECT n.*, b.title AS book_title FROM notes n LEFT JOIN books b ON b.id = n.book_id "
                       "WHERE n.id = ?", (note_id,)).fetchone()
    return _note_dict(row) if row else None


def _clean_note(data: dict, current: dict | None = None) -> dict:
    base = dict(current or {})
    base.update({k: v for k, v in data.items() if k in ("title", "body", "category", "book_id", "tags", "pinned")})
    category = str(base.get("category") or "idea")
    if category not in CATEGORIES:
        raise ValidationError(f"Неизвестная категория. Доступно: {', '.join(CATEGORIES)}")
    book_id = base.get("book_id")
    book_id = int(book_id) if book_id not in (None, "", 0, "0") else None
    tags = parse_labels(base.get("tags"))
    return {
        "title": str(base.get("title") or "").strip()[:300],
        "body": str(base.get("body") or ""),
        "category": category,
        "book_id": book_id,
        "tags": ", ".join(tags) or None,
        "pinned": 1 if base.get("pinned") in (1, "1", True, "true") else 0,
    }


def create_note(conn: sqlite3.Connection, data: dict) -> dict:
    n = _clean_note(data)
    if n["book_id"] and not conn.execute("SELECT 1 FROM books WHERE id = ?", (n["book_id"],)).fetchone():
        raise ValidationError("Книга не найдена")
    now = _now()
    with conn:
        cur = conn.execute("INSERT INTO notes (title, body, category, book_id, tags, pinned, created_at, updated_at) "
                           "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                           (n["title"], n["body"], n["category"], n["book_id"], n["tags"], n["pinned"], now, now))
    return get_note(conn, int(cur.lastrowid))


def update_note(conn: sqlite3.Connection, note_id: int, data: dict) -> dict:
    current = get_note(conn, note_id)
    if current is None:
        raise KeyError(note_id)
    n = _clean_note(data, current)
    with conn:
        conn.execute("UPDATE notes SET title = ?, body = ?, category = ?, book_id = ?, tags = ?, pinned = ?, "
                     "updated_at = ? WHERE id = ?",
                     (n["title"], n["body"], n["category"], n["book_id"], n["tags"], n["pinned"], _now(), note_id))
    return get_note(conn, note_id)


def delete_note(conn: sqlite3.Connection, note_id: int) -> bool:
    with conn:
        return conn.execute("DELETE FROM notes WHERE id = ?", (note_id,)).rowcount > 0


def notes_meta(conn: sqlite3.Connection) -> dict:
    counts = {r["category"]: r["n"] for r in conn.execute("SELECT category, COUNT(*) n FROM notes GROUP BY category")}
    tags: dict[str, int] = {}
    for r in conn.execute("SELECT tags FROM notes WHERE tags IS NOT NULL"):
        for t in parse_labels(r["tags"]):
            tags[t] = tags.get(t, 0) + 1
    return {
        "categories": [{"id": k, "title": v, "count": counts.get(k, 0)} for k, v in CATEGORIES.items()],
        "total": sum(counts.values()),
        "tags": sorted(tags, key=lambda t: (-tags[t], t)),
    }


# --------------------------------------------------------------------------- #
# Библиотека
# --------------------------------------------------------------------------- #
def _book_dict(row: sqlite3.Row) -> dict:
    d = dict(row)
    d["status_title"] = BOOK_STATUSES.get(d["status"], d["status"])
    d["progress_pct"] = (round(min(d["current_page"] or 0, d["total_pages"]) / d["total_pages"] * 100)
                         if d.get("total_pages") else (100 if d["status"] == "done" else None))
    return d


def list_books(conn: sqlite3.Connection) -> list[dict]:
    rows = conn.execute("""
        SELECT b.*, COUNT(n.id) AS notes_count FROM books b LEFT JOIN notes n ON n.book_id = b.id
        GROUP BY b.id
        ORDER BY CASE b.status WHEN 'reading' THEN 0 WHEN 'planned' THEN 1 ELSE 2 END, b.updated_at DESC""")
    return [_book_dict(r) for r in rows]


def get_book(conn: sqlite3.Connection, book_id: int) -> dict | None:
    row = conn.execute("SELECT b.*, (SELECT COUNT(*) FROM notes WHERE book_id = b.id) AS notes_count "
                       "FROM books b WHERE b.id = ?", (book_id,)).fetchone()
    return _book_dict(row) if row else None


def save_book(conn: sqlite3.Connection, data: dict, book_id: int | None = None) -> dict:
    current = get_book(conn, book_id) if book_id else {}
    if book_id and current is None:
        raise KeyError(book_id)
    base = dict(current or {})
    base.update(data)
    title = " ".join(str(base.get("title") or "").split())
    if not title:
        raise ValidationError("Укажите название книги")
    status = base.get("status") or "reading"
    if status not in BOOK_STATUSES:
        raise ValidationError("Статус: planned, reading или done")
    total = _int(base.get("total_pages"), "Страниц всего", 1, 100000)
    page = _int(base.get("current_page"), "current_page", 0, 100000)
    rating = _int(base.get("rating"), "Оценка", 1, 5)
    today = datetime.now().strftime("%Y-%m-%d")
    started = base.get("started_at") or (today if status in ("reading", "done") else None)
    finished = base.get("finished_at") or (today if status == "done" else None)
    if status != "done":
        finished = None
    if status == "done" and total:
        page = total
    values = (title, (str(base.get("author") or "").strip() or None), status, total, page, rating,
              (str(base.get("summary") or "").strip() or None), started, finished)
    now = _now()
    with conn:
        if book_id:
            conn.execute("UPDATE books SET title=?, author=?, status=?, total_pages=?, current_page=?, rating=?, "
                         "summary=?, started_at=?, finished_at=?, updated_at=? WHERE id=?", values + (now, book_id))
        else:
            book_id = conn.execute("INSERT INTO books (title, author, status, total_pages, current_page, rating, "
                                   "summary, started_at, finished_at, created_at, updated_at) "
                                   "VALUES (?,?,?,?,?,?,?,?,?,?,?)", values + (now, now)).lastrowid
    return get_book(conn, int(book_id))


def delete_book(conn: sqlite3.Connection, book_id: int) -> bool:
    with conn:
        return conn.execute("DELETE FROM books WHERE id = ?", (book_id,)).rowcount > 0


# --------------------------------------------------------------------------- #
# Изображения в заметках
# --------------------------------------------------------------------------- #
def save_upload(data: bytes) -> dict:
    if len(data) > config.MAX_UPLOAD_BYTES:
        raise ValidationError("Файл слишком большой (максимум 30 МБ)")
    ext = _detect_image(data)
    if ext is None:
        raise ValidationError("Поддерживаются только изображения PNG, JPG, WEBP, GIF")
    folder = config.DATA_DIR / "files"
    folder.mkdir(parents=True, exist_ok=True)
    name = f"note_{datetime.now():%Y%m%d%H%M%S}_{uuid.uuid4().hex[:6]}.{ext}"
    (folder / name).write_bytes(data)
    return {"url": f"/files/{name}", "path": str(folder / name)}
