#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
src="$here/plugin/assets/icon-source/shiba-sunglasses.png"
out="$here/plugin/extension/icons"
[ -f "$src" ] || { echo "Missing source icon: $src" >&2; exit 1; }
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

chrome="${CHROME_BIN:-}"
if [ -z "$chrome" ]; then
  chrome="$(ls -d "$HOME"/Library/Caches/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-mac-arm64/chrome-headless-shell 2>/dev/null | tail -1 || true)"
fi
[ -n "$chrome" ] || chrome="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"

cat > "$work/tile.html" <<EOF
<body style="margin:0;background:transparent">
  <div style="position:relative;width:512px;height:512px;border-radius:96px;overflow:hidden">
    <img src="file://$src" style="width:100%;height:100%;display:block;object-fit:cover;transform:scale(1.18) translateY(-1%);transform-origin:50% 45%" />
    <div style="position:absolute;inset:0;border-radius:96px;box-shadow:inset 0 0 0 10px rgba(0,0,0,0.09)"></div>
  </div>
</body>
EOF
profile="$(mktemp -d)"
"$chrome" --headless --default-background-color=00000000 --hide-scrollbars --force-device-scale-factor=1 \
  --window-size=512,512 --user-data-dir="$profile" --screenshot="$work/tile.png" "file://$work/tile.html" >/dev/null 2>&1
rm -rf "$profile"

python3 - "$src" "$work/tile.png" "$out" <<'EOF'
import os, sys
from collections import deque
import numpy as np
from PIL import Image, ImageEnhance, ImageFilter

src_path, tile_path, out_dir = sys.argv[1], sys.argv[2], sys.argv[3]
im = Image.open(src_path).convert("RGBA")
arr = np.asarray(im, dtype=np.float32)
H, W, _ = arr.shape
R, G, B = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]

is_sage = (G >= R - 8) & (G > B + 6) & (R < 205) & (G > 85) & (B < 175)

visited = np.zeros((H, W), dtype=bool)
q = deque()
for x in range(W):
    for y in (0, 1, H - 2, H - 1):
        if is_sage[y, x] and not visited[y, x]:
            visited[y, x] = True
            q.append((y, x))
for y in range(H):
    for x in (0, 1, W - 2, W - 1):
        if is_sage[y, x] and not visited[y, x]:
            visited[y, x] = True
            q.append((y, x))

while q:
    y, x = q.popleft()
    for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
        ny, nx = y + dy, x + dx
        if 0 <= ny < H and 0 <= nx < W and not visited[ny, nx] and is_sage[ny, nx]:
            visited[ny, nx] = True
            q.append((ny, nx))

fg_mask = Image.fromarray(((~visited).astype(np.uint8) * 255), mode="L")
fg_smooth = fg_mask.filter(ImageFilter.MinFilter(3)).filter(ImageFilter.GaussianBlur(radius=1.0))
cut = im.copy()
cut.putalpha(fg_smooth)

alpha_arr = np.asarray(fg_smooth)
ys, xs = np.where(alpha_arr > 20)
x0, x1 = int(xs.min()), int(xs.max())
y0 = int(ys.min())
head_w = x1 - x0
crop_h = min(H - y0, int(head_w * 0.96))
side = max(head_w, crop_h)
pad = int(side * 0.015)
sq = side + 2 * pad

light_512 = Image.new("RGBA", (sq, sq), (0, 0, 0, 0))
px = int(round((sq - head_w) / 2)) - x0
py = pad - y0
light_512.paste(cut, (px, py), cut)
light_512 = light_512.resize((512, 512), Image.Resampling.LANCZOS)

def soften_saturation(img, factor=0.72):
    r, g, b, a = img.split()
    rgb = Image.merge("RGB", (r, g, b))
    rgb = ImageEnhance.Color(rgb).enhance(factor)
    nr, ng, nb = rgb.split()
    return Image.merge("RGBA", (nr, ng, nb, a))

light_512 = soften_saturation(light_512, 0.42)

a = light_512.split()[3]
halo_alpha = a.filter(ImageFilter.MaxFilter(25)).filter(ImageFilter.GaussianBlur(radius=4))
halo = Image.new("RGBA", (512, 512), (255, 250, 240, 255))
halo.putalpha(halo_alpha.point(lambda v: int(v * 0.82)))
dark_512 = Image.alpha_composite(halo, light_512)

tile_512 = soften_saturation(Image.open(tile_path).convert("RGBA"), 0.48)

def save_resized(img, size, dest):
    r = img.resize((size, size), Image.Resampling.LANCZOS)
    if size <= 32:
        r = r.filter(ImageFilter.UnsharpMask(radius=0.55, percent=70, threshold=2))
    r.save(dest)

for s in (16, 24, 32):
    save_resized(light_512, s, os.path.join(out_dir, f"action-light-{s}.png"))
    save_resized(dark_512, s, os.path.join(out_dir, f"action-dark-{s}.png"))
for s in (16, 24, 32, 48, 128):
    save_resized(tile_512, s, os.path.join(out_dir, f"mark-{s}.png"))
EOF

for s in 16 32 48 128; do cp "$out/mark-$s.png" "$out/$s.png"; done

python3 - "$here/plugin/extension/brand-icon.js" "$out/mark-128.png" <<'EOF'
import base64, sys
path, icon = sys.argv[1], sys.argv[2]
lines = open(path, encoding='utf-8').read().split('\n')
i = next(n for n, l in enumerate(lines) if l.startswith('globalThis.CindyBrandIcon='))
lines[i] = "globalThis.CindyBrandIcon='data:image/png;base64," + base64.b64encode(open(icon, 'rb').read()).decode() + "';"
open(path, 'w', encoding='utf-8').write('\n'.join(lines))
EOF
echo "Icons written to $out"
