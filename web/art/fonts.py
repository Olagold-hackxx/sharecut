"""Cuts the two typefaces down to the letters the pages use.   python web/art/fonts.py    (pip install fonttools brotli)

Run it again after adding Chinese text. Letters it has not seen still show, in the phone's own Chinese font.
"""
import re, urllib.request
from io import BytesIO
from pathlib import Path
from fontTools import subset
from fontTools.ttLib import TTFont

web = Path(__file__).resolve().parent.parent
raw = "https://raw.githubusercontent.com/google/fonts/main/ofl/"
text = "".join(f.read_text() for p in ("*.html", "src/**/*.ts", "public/*.js", "vite.config.ts") for f in web.glob(p))
chinese = sorted({ord(c) for c in text if re.match(r"[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]", c)} | {ord(c) for c in "，。！？：；、（）“”年月日"})
latin = [*range(0x20, 0x7F), *range(0xA0, 0x180), *map(ord, "₦–—‘’“”…•→ƁɓƊɗƘƙƳƴǸǹḾḿḄḅṄṅṢṣẸẹỊịỌọỤụẹ́"), *range(0x300, 0x30A), 0x323]


def cut(url, name, points):
    font = TTFont(BytesIO(urllib.request.urlopen(raw + url).read()))
    o = subset.Options(flavor="woff2", layout_features=["kern", "liga", "mark", "mkmk", "ccmp", "tnum", "palt", "halt"])
    s = subset.Subsetter(o); s.populate(unicodes=points); s.subset(font)
    subset.save_font(font, web / "src/fonts" / name, o)
    missing = "".join(chr(p) for p in points if p not in font.getBestCmap())
    print(name, len(points), "letters,", (web / "src/fonts" / name).stat().st_size, "bytes. Not in the font:", missing or "none")


cut("epilogue/Epilogue%5Bwght%5D.ttf", "epilogue.woff2", latin)
cut("notosanssc/NotoSansSC%5Bwght%5D.ttf", "noto-sans-sc.woff2", chinese)
