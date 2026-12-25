"""Crops the renders and saves them as WebP for the pages.   python web/art/pack.py RENDER_DIR web/src/img"""
import sys
from pathlib import Path
from PIL import Image

src, out = Path(sys.argv[1]), Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)

frames = [Image.open(f).convert("RGBA").crop((20, 90, 1260, 845)) for f in sorted(src.glob("market??.png"))]
if frames:
    for name, width, quality in (("market", 1240, 78), ("market-small", 720, 72)):
        size = (width, round(755 * width / 1240))
        fit = [f.resize(size, Image.LANCZOS) for f in frames]
        fit[0].save(out / f"{name}.webp", quality=84, method=6)
        fit[0].save(out / f"{name.replace('market', 'market-loop')}.webp", save_all=True, append_images=fit[1:], duration=90, loop=0, quality=quality, method=4)

for f in sorted(src.glob("*.png")):
    if f.stem.startswith("market"): continue
    im = Image.open(f).convert("RGBA")
    x0, y0, x1, y1 = im.getbbox()
    half, x, y = max(x1 - x0, y1 - y0) / 2 + 3, (x0 + x1) / 2, (y0 + y1) / 2
    im.crop(tuple(int(v) for v in (x - half, y - half, x + half, y + half))).resize((320, 320), Image.LANCZOS).save(out / f"{'coin' if f.stem == 'cutcoin' else f.stem}.webp", quality=86, method=6)
