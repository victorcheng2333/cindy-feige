#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
python3 - "$here" "$here/../../apps/desktop" <<'EOF'
import base64, re, sys
from PIL import Image, ImageDraw, ImageFilter

here, desktop = sys.argv[1:3]
icons = f"{here}/plugin/extension/icons/"
master = Image.open(f"{desktop}/resources/icon-master-1024.png").convert("RGB")
cutout = Image.open(f"{desktop}/src/renderer/assets/login/shiba/feizai@2x.webp").convert("RGBA")
S = 2048


def tile(px):
    zoom = 1.1 if px <= 32 else 1
    side = 1024 / zoom
    top = 160 * (zoom - 1)
    box = tuple(int(v) for v in (512 - side / 2, top, 512 + side / 2, top + side))
    art = master.crop(box).resize((S, S), Image.LANCZOS).convert("RGBA")
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, S - 1, S - 1), int(S * 0.225), fill=255)
    art.putalpha(mask)
    out = art.resize((px, px), Image.LANCZOS)
    return out.filter(ImageFilter.UnsharpMask(0.6, 70, 0)) if px <= 32 else out


for px in (16, 32, 48, 128):
    tile(px).save(f"{icons}{px}.png")
for px in (16, 24, 32, 48, 128):
    tile(px).save(f"{icons}mark-{px}.png")
tile(256).save(f"{here}/plugin/assets/icon.png")

w = cutout.width
head = cutout.crop(tuple(int(w * v) for v in (0.085, 0.1, 0.905, 0.92)))
for scheme in ("light", "dark"):
    canvas = Image.new("RGBA", (1600, 1600), (0, 0, 0, 0))
    if scheme == "light":
        canvas.alpha_composite(head.resize((1600, 1600), Image.LANCZOS))
    else:
        inner = head.resize((1500, 1500), Image.LANCZOS)
        shape = Image.new("L", (1600, 1600), 0)
        shape.paste(inner.getchannel("A"), (50, 90))
        edge = shape.filter(ImageFilter.MaxFilter(41)).filter(ImageFilter.GaussianBlur(26))
        glow = Image.new("RGBA", (1600, 1600), (255, 246, 230, 0))
        glow.putalpha(edge.point(lambda v: int(v * 0.6)))
        canvas.alpha_composite(glow)
        canvas.alpha_composite(inner, (50, 90))
    for px in (16, 24, 32):
        out = canvas.resize((px, px), Image.LANCZOS)
        alpha = out.getchannel("A")
        out = out.filter(ImageFilter.UnsharpMask(0.6, 80, 0))
        out.putalpha(alpha)
        out.save(f"{icons}action-{scheme}-{px}.png")

brand = f"{here}/plugin/extension/brand-icon.js"
source = open(brand, encoding="utf8").read()
with open(f"{icons}mark-128.png", "rb") as f:
    data = "data:image/png;base64," + base64.b64encode(f.read()).decode()
source, count = re.subn(r"data:image/png;base64,[A-Za-z0-9+/=]+", lambda _: data, source)
assert count == 1, "brand-icon.js must inline exactly one icon"
with open(brand, "w", encoding="utf8") as f:
    f.write(source)
EOF
