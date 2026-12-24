"""Grades the renders and saves them as WebP for the pages.   python web/art/pack.py RENDER_DIR web/src/img"""
import sys
from pathlib import Path
from PIL import Image, ImageEnhance

src, out = Path(sys.argv[1]), Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)


def grade(im, colour, contrast):
    a = im.getchannel("A") if im.mode == "RGBA" else None
    im = ImageEnhance.Contrast(ImageEnhance.Color(im.convert("RGB")).enhance(colour)).enhance(contrast)
    if a: im.putalpha(a)
    return im


for f in sorted(src.glob("*.png")):
    im = Image.open(f)
    if f.stem == "stall":
        im = grade(im.convert("RGB"), 1.2, 1.06)
        im.save(out / "stall.webp", quality=80, method=6)
        im.resize((720, 840), Image.LANCZOS).save(out / "stall-small.webp", quality=76, method=6)
    else:
        im = grade(im.convert("RGBA"), 1.3, 1.08)
        if f.stem != "ribbon": im = im.resize((320, 320), Image.LANCZOS)
        im.save(out / f"{f.stem}.webp", quality=82, method=6)
