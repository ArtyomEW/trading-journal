"""Подключение к SQLite, схема и миграции, резервное копирование."""
from __future__ import annotations

import sqlite3
from datetime import datetime
from pathlib import Path

from . import config

# Каждый элемент — миграция на следующую версию схемы (PRAGMA user_version).
# Новые изменения схемы добавляются ТОЛЬКО в конец списка.
MIGRATIONS: list[str] = [
    # v1 — исходная схема
    """
    CREATE TABLE trades (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        symbol        TEXT    NOT NULL,
        market        TEXT,
        direction     TEXT    NOT NULL CHECK (direction IN ('long', 'short')),
        status        TEXT    NOT NULL DEFAULT 'closed' CHECK (status IN ('open', 'closed')),
        account       TEXT,
        opened_at     TEXT    NOT NULL,
        closed_at     TEXT,
        entry_price   REAL,
        exit_price    REAL,
        quantity      REAL,
        stop_loss     REAL,
        take_profit   REAL,
        fees          REAL    NOT NULL DEFAULT 0,
        pnl           REAL,
        pnl_manual    INTEGER NOT NULL DEFAULT 0,
        risk_amount   REAL,
        r_multiple    REAL,
        strategy      TEXT,
        timeframe     TEXT,
        setup         TEXT,
        exit_reason   TEXT,
        emotions      TEXT,
        lessons       TEXT,
        notes         TEXT,
        rating        INTEGER CHECK (rating BETWEEN 1 AND 5),
        followed_plan INTEGER CHECK (followed_plan IN (0, 1)),
        created_at    TEXT    NOT NULL,
        updated_at    TEXT    NOT NULL
    );
    CREATE INDEX idx_trades_opened   ON trades (opened_at);
    CREATE INDEX idx_trades_closed   ON trades (closed_at);
    CREATE INDEX idx_trades_symbol   ON trades (symbol);
    CREATE INDEX idx_trades_strategy ON trades (strategy);

    -- Метки сделки: kind = 'tag' (произвольные теги) или 'mistake' (ошибки)
    CREATE TABLE trade_labels (
        trade_id INTEGER NOT NULL REFERENCES trades (id) ON DELETE CASCADE,
        kind     TEXT    NOT NULL CHECK (kind IN ('tag', 'mistake')),
        label    TEXT    NOT NULL,
        PRIMARY KEY (trade_id, kind, label)
    );
    CREATE INDEX idx_labels_label ON trade_labels (kind, label);

    CREATE TABLE screenshots (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        trade_id   INTEGER NOT NULL REFERENCES trades (id) ON DELETE CASCADE,
        filename   TEXT    NOT NULL UNIQUE,
        kind       TEXT    NOT NULL DEFAULT 'other' CHECK (kind IN ('entry', 'exit', 'other')),
        caption    TEXT,
        created_at TEXT    NOT NULL
    );
    CREATE INDEX idx_shots_trade ON screenshots (trade_id);
    """,
    # v2 — счета с начальным балансом, плейбук стратегий, чек-лист правил в сделке
    """
    CREATE TABLE accounts (
        name             TEXT PRIMARY KEY,
        currency         TEXT NOT NULL DEFAULT 'USD',
        starting_balance REAL NOT NULL DEFAULT 0,
        notes            TEXT,
        created_at       TEXT NOT NULL
    );
    CREATE TABLE strategies (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        name        TEXT    NOT NULL UNIQUE,
        description TEXT,
        rules       TEXT,               -- правила входа, по одному на строку
        active      INTEGER NOT NULL DEFAULT 1,
        created_at  TEXT    NOT NULL,
        updated_at  TEXT    NOT NULL
    );
    ALTER TABLE trades ADD COLUMN rules_checked TEXT;   -- JSON-список выполненных правил
    ALTER TABLE trades ADD COLUMN rules_total   INTEGER; -- сколько правил было в чек-листе
    """,
    # v3 — библиотека книг, заметки (блокнот трейдера), настройки, экономический календарь
    """
    CREATE TABLE books (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        title        TEXT    NOT NULL,
        author       TEXT,
        status       TEXT    NOT NULL DEFAULT 'reading' CHECK (status IN ('planned', 'reading', 'done')),
        total_pages  INTEGER,
        current_page INTEGER,
        rating       INTEGER CHECK (rating BETWEEN 1 AND 5),
        summary      TEXT,
        started_at   TEXT,
        finished_at  TEXT,
        created_at   TEXT    NOT NULL,
        updated_at   TEXT    NOT NULL
    );
    CREATE TABLE notes (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        title      TEXT    NOT NULL DEFAULT '',
        body       TEXT    NOT NULL DEFAULT '',
        category   TEXT    NOT NULL DEFAULT 'idea',
        book_id    INTEGER REFERENCES books (id) ON DELETE SET NULL,
        tags       TEXT,
        pinned     INTEGER NOT NULL DEFAULT 0,
        created_at TEXT    NOT NULL,
        updated_at TEXT    NOT NULL
    );
    CREATE INDEX idx_notes_updated ON notes (updated_at);
    CREATE INDEX idx_notes_book    ON notes (book_id);
    CREATE TABLE settings (
        key   TEXT PRIMARY KEY,
        value TEXT
    );
    CREATE TABLE econ_events (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        event_time TEXT NOT NULL,   -- локальное время ГГГГ-ММ-ДДTЧЧ:ММ
        country    TEXT NOT NULL,   -- валюта: USD, EUR, ...
        title      TEXT NOT NULL,
        impact     TEXT,            -- High | Medium | Low | Holiday
        forecast   TEXT,
        previous   TEXT,
        UNIQUE (event_time, country, title)
    );
    CREATE INDEX idx_events_time ON econ_events (event_time);
    """,
    # v4 — исходный результат и сессия исторических сделок без цен и времени выхода
    """
    ALTER TABLE trades ADD COLUMN imported_r REAL;
    ALTER TABLE trades ADD COLUMN imported_outcome TEXT CHECK (imported_outcome IN ('W','L','D'));
    ALTER TABLE trades ADD COLUMN imported_session TEXT;
    """,
    # v5 — отличаем восстановленный по R выход от фактической цены исполнения.
    """
    ALTER TABLE trades ADD COLUMN exit_estimated INTEGER NOT NULL DEFAULT 0 CHECK (exit_estimated IN (0,1));
    """,
    # v6 — неизменяемая оценка на момент регистрации открытой сделки
    """
    CREATE TABLE IF NOT EXISTS trade_forecasts (
        trade_id    INTEGER PRIMARY KEY REFERENCES trades(id) ON DELETE CASCADE,
        captured_at TEXT NOT NULL,
        prediction  TEXT NOT NULL
    );
    """,
]


def connect(path: Path | str | None = None) -> sqlite3.Connection:
    """Открыть базу (создаётся при первом запуске) и применить миграции."""
    config.ensure_dirs()
    conn = sqlite3.connect(str(path or config.DB_PATH), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    # Регистронезависимое сравнение для кириллицы (встроенный NOCASE понимает только латиницу)
    conn.create_function("ulower", 1, lambda s: s.casefold() if isinstance(s, str) else s, deterministic=True)
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA busy_timeout = 5000")
    migrate(conn)
    return conn


def migrate(conn: sqlite3.Connection) -> None:
    version = conn.execute("PRAGMA user_version").fetchone()[0]
    for number, script in enumerate(MIGRATIONS[version:], start=version + 1):
        with conn:
            conn.executescript(script)
            conn.execute(f"PRAGMA user_version = {number}")


def backup(conn: sqlite3.Connection, dest: Path | None = None) -> Path:
    """Сделать согласованную копию базы через SQLite backup API."""
    config.ensure_dirs()
    if dest is None:
        stamp = datetime.now().strftime("%Y-%m-%d_%H%M%S")
        dest = config.BACKUP_DIR / f"journal_{stamp}.db"
    target = sqlite3.connect(str(dest))
    try:
        conn.backup(target)
    finally:
        target.close()
    return dest


def daily_backup(conn: sqlite3.Connection) -> Path | None:
    """Одна автоматическая копия в день; хранятся последние BACKUPS_TO_KEEP."""
    config.ensure_dirs()
    today = datetime.now().strftime("%Y-%m-%d")
    existing = sorted(config.BACKUP_DIR.glob("journal_*.db"))
    if any(p.name.startswith(f"journal_{today}") for p in existing):
        return None
    if conn.execute("SELECT COUNT(*) FROM trades").fetchone()[0] == 0:
        return None
    made = backup(conn)
    existing = sorted(config.BACKUP_DIR.glob("journal_*.db"))
    for old in existing[: max(0, len(existing) - config.BACKUPS_TO_KEEP)]:
        old.unlink(missing_ok=True)
    return made
