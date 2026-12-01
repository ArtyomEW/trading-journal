"""Пути и настройки приложения.

Все данные (база, скриншоты, резервные копии) лежат в папке ``data`` рядом
с программой. Расположение можно переопределить переменной окружения
``TJ_DATA_DIR``, порт веб-интерфейса — переменной ``TJ_PORT``.
"""
from __future__ import annotations

import os
from pathlib import Path

PACKAGE_DIR = Path(__file__).resolve().parent
ROOT_DIR = PACKAGE_DIR.parent

DATA_DIR = Path(os.environ.get("TJ_DATA_DIR", ROOT_DIR / "data")).resolve()
DB_PATH = DATA_DIR / "journal.db"
SHOTS_DIR = DATA_DIR / "screenshots"
BACKUP_DIR = DATA_DIR / "backups"
STATIC_DIR = PACKAGE_DIR / "static"

HOST = "127.0.0.1"
PORT = int(os.environ.get("TJ_PORT", "8765"))

MAX_UPLOAD_BYTES = 30 * 1024 * 1024  # 30 МБ на один скриншот
BACKUPS_TO_KEEP = 30

VERSION = "1.4.0"


def set_data_dir(path: str | Path) -> None:
    global DATA_DIR, DB_PATH, SHOTS_DIR, BACKUP_DIR
    DATA_DIR = Path(path).resolve()
    DB_PATH = DATA_DIR / "journal.db"
    SHOTS_DIR = DATA_DIR / "screenshots"
    BACKUP_DIR = DATA_DIR / "backups"


def ensure_dirs() -> None:
    for d in (DATA_DIR, SHOTS_DIR, BACKUP_DIR):
        d.mkdir(parents=True, exist_ok=True)
