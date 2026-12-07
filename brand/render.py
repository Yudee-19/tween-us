"""Render the brand images in public/ with headless Chrome (or Edge).

    python brand/render.py

Makes public/og.png (1200x630 link preview) from brand/og.html, and the PNG app icons
(apple-touch-icon.png 180, icon-192.png, icon-512.png) from public/icon.svg.
Needs an internet connection for the Google Fonts used in og.html.
"""
import os
import pathlib
import shutil
import subprocess
import tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "public"
CANDIDATES = [
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    "google-chrome", "chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
]
browser = next((c for c in CANDIDATES if os.path.exists(c) or shutil.which(c)), None)
if not browser:
    raise SystemExit("Chrome or Edge not found")


def shot(page: pathlib.Path, out: pathlib.Path, w: int, h: int) -> None:
    with tempfile.TemporaryDirectory() as profile:
        subprocess.run([
            browser, "--headless=new", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1",
            f"--user-data-dir={profile}", f"--window-size={w},{h}", "--virtual-time-budget=8000",
            f"--screenshot={out}", page.as_uri(),
        ], check=True, capture_output=True)
    print("wrote", out.relative_to(ROOT), f"{w}x{h}")


shot(ROOT / "brand" / "og.html", PUBLIC / "og.png", 1200, 630)

icon_svg = (PUBLIC / "icon.svg").read_text(encoding="utf8")
for name, size in [("apple-touch-icon.png", 180), ("icon-192.png", 192), ("icon-512.png", 512)]:
    with tempfile.TemporaryDirectory() as tmp:
        page = pathlib.Path(tmp) / "icon.html"
        # Full-bleed square (iOS rounds the corners itself), so the tile's own corners are filled.
        page.write_text(
            f'<!doctype html><html><body style="margin:0;background:#1E1B22;width:{size}px;height:{size}px;overflow:hidden">'
            f'<div style="width:{size}px;height:{size}px">{icon_svg.replace("<svg ", f"<svg style=\'display:block;width:{size}px;height:{size}px\' ", 1)}</div>'
            f'</body></html>', encoding="utf8")
        shot(page, PUBLIC / name, size, size)
