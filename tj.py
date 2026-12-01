"""Точка входа: python tj.py <команда>. Справка: python tj.py -h"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from tradejournal.cli import main  # noqa: E402

if __name__ == "__main__":
    main()
