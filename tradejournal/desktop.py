"""Интеграция с Windows: иконка приложения и ярлыки на рабочем столе / в меню «Пуск»."""
from __future__ import annotations

import math
import os
import struct
import subprocess
import sys
from pathlib import Path

from . import config

ICON_PATH = config.PACKAGE_DIR / "static" / "icon.ico"
APP_NAME = "Trading Journal"


# --------------------------------------------------------------------------- #
# Иконка: зелёный скруглённый квадрат с линией графика (рисуем сами, без PIL)
# --------------------------------------------------------------------------- #
def _seg_dist(px, py, ax, ay, bx, by) -> float:
    dx, dy = bx - ax, by - ay
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))


def _pixel(x: float, y: float) -> tuple[float, float, float, float]:
    """Цвет точки в координатах 0..32 (RGBA, 0..1)."""
    r = 7.0
    cx, cy = min(max(x, r), 32 - r), min(max(y, r), 32 - r)
    if math.hypot(x - cx, y - cy) > r:
        return 0, 0, 0, 0
    pts = [(6, 22), (12, 15), (17, 19), (26, 9)]
    d = min(_seg_dist(x, y, *pts[i], *pts[i + 1]) for i in range(3))
    if d < 1.6:
        return 1, 1, 1, 1
    k = y / 32  # лёгкий вертикальный градиент
    return (0.06 - 0.02 * k, 0.76 - 0.12 * k, 0.53 - 0.08 * k, 1)


def _render(size: int, ss: int = 4) -> bytes:
    rows = []
    for py in range(size - 1, -1, -1):  # BMP хранит строки снизу вверх
        row = bytearray()
        for px in range(size):
            acc = [0.0] * 4
            for sy in range(ss):
                for sx in range(ss):
                    c = _pixel((px + (sx + .5) / ss) * 32 / size, (py + (sy + .5) / ss) * 32 / size)
                    a = c[3]
                    acc[0] += c[0] * a; acc[1] += c[1] * a; acc[2] += c[2] * a; acc[3] += a
            n = ss * ss
            a = acc[3] / n
            rgb = [acc[i] / acc[3] if acc[3] else 0 for i in range(3)]
            row += bytes((round(rgb[2] * 255), round(rgb[1] * 255), round(rgb[0] * 255), round(a * 255)))
        rows.append(bytes(row))
    pixels = b"".join(rows)
    mask = b"\x00" * (((size + 31) // 32) * 4 * size)
    header = struct.pack("<IiiHHIIiiII", 40, size, size * 2, 1, 32, 0, len(pixels) + len(mask), 0, 0, 0, 0)
    return header + pixels + mask


def make_icon(path: Path = ICON_PATH) -> Path:
    sizes = [16, 24, 32, 48, 64, 128, 256]
    images = [_render(s, ss=4 if s <= 64 else 2) for s in sizes]
    out = struct.pack("<HHH", 0, 1, len(sizes))
    offset = 6 + 16 * len(sizes)
    for s, img in zip(sizes, images):
        out += struct.pack("<BBBBHHII", s % 256, s % 256, 0, 0, 1, 32, len(img), offset)
        offset += len(img)
    path.write_bytes(out + b"".join(images))
    return path


# --------------------------------------------------------------------------- #
# Окно приложения: развернуть на весь экран
# --------------------------------------------------------------------------- #
def _windows_with_title(prefix: str) -> set[int]:
    import ctypes
    from ctypes import wintypes
    user32 = ctypes.windll.user32
    found: set[int] = set()

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def callback(hwnd, _):
        if user32.IsWindowVisible(hwnd):
            buf = ctypes.create_unicode_buffer(256)
            user32.GetWindowTextW(hwnd, buf, 256)
            if buf.value.startswith(prefix):
                found.add(int(hwnd))
        return True

    user32.EnumWindows(callback, 0)
    return found


def maximize_new_window(before: set[int], prefix: str = APP_NAME, timeout: float = 40.0, hold: float = 6.0) -> bool:
    """Дождаться нового окна журнала и развернуть его на весь экран.

    Edge игнорирует --start-maximized для окон-приложений и может восстановить прошлый размер
    уже после появления окна, поэтому ещё несколько секунд следим и разворачиваем повторно.
    """
    if os.name != "nt":
        return False
    import ctypes
    import time
    user32 = ctypes.windll.user32
    deadline = time.monotonic() + timeout
    windows: set[int] = set()
    while time.monotonic() < deadline and not windows:
        windows = _windows_with_title(prefix) - before
        if not windows:
            time.sleep(0.2)
    if not windows:
        return False
    hold_until = time.monotonic() + hold
    while time.monotonic() < hold_until:
        for hwnd in windows:
            if user32.IsWindow(hwnd) and not user32.IsZoomed(hwnd):
                user32.ShowWindow(hwnd, 3)  # SW_MAXIMIZE
                user32.SetForegroundWindow(hwnd)
        time.sleep(0.25)
    return True


def existing_windows(prefix: str = APP_NAME) -> set[int]:
    return _windows_with_title(prefix) if os.name == "nt" else set()


# --------------------------------------------------------------------------- #
# Ярлыки
# --------------------------------------------------------------------------- #
def _pythonw() -> str:
    exe = Path(sys.executable)
    cand = exe.with_name("pythonw.exe")
    return str(cand if cand.is_file() else exe)


def _ps_quote(s: str) -> str:
    return "'" + s.replace("'", "''") + "'"


def create_shortcut(lnk: Path, target: str, args: str, workdir: Path, icon: Path, description: str) -> None:
    script = (
        "$s = (New-Object -ComObject WScript.Shell).CreateShortcut(" + _ps_quote(str(lnk)) + ");"
        f"$s.TargetPath = {_ps_quote(target)};"
        f"$s.Arguments = {_ps_quote(args)};"
        f"$s.WorkingDirectory = {_ps_quote(str(workdir))};"
        f"$s.IconLocation = {_ps_quote(str(icon) + ',0')};"
        f"$s.Description = {_ps_quote(description)};"
        "$s.Save()"
    )
    subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", script],
                   check=True, capture_output=True)


def special_folder(name: str) -> Path:
    out = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command",
                          f"[Environment]::GetFolderPath('{name}')"], capture_output=True, text=True, check=True)
    return Path(out.stdout.strip())


def install(desktop: bool = True, start_menu: bool = True) -> list[Path]:
    """Создать иконку и ярлыки «Trading Journal» (запуск без консоли, отдельным окном)."""
    if os.name != "nt":
        raise RuntimeError("Ярлыки создаются только в Windows")
    icon = make_icon()
    tj = config.ROOT_DIR / "tj.py"
    made = []
    targets = []
    if desktop:
        targets.append(special_folder("Desktop"))
    if start_menu:
        targets.append(special_folder("Programs"))
    for folder in targets:
        lnk = folder / f"{APP_NAME}.lnk"
        create_shortcut(lnk, _pythonw(), f'"{tj}" app', config.ROOT_DIR, icon, "Дневник сделок трейдера")
        made.append(lnk)
    return made
