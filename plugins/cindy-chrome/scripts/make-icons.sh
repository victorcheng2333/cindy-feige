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

render() {
  local name="$1" ring="$2"
  cat > "$work/$name.html" <<EOF
<body style="margin:0;background:transparent">
  <div style="position:relative;width:512px;height:512px;border-radius:112px;overflow:hidden">
    <img src="file://$src" style="width:100%;height:100%;display:block;object-fit:cover" />
    <div style="position:absolute;inset:0;border-radius:112px;box-shadow:inset 0 0 0 $ring"></div>
  </div>
</body>
EOF
  local profile
  profile="$(mktemp -d)"
  "$chrome" --headless --default-background-color=00000000 --hide-scrollbars --force-device-scale-factor=1 \
    --window-size=512,512 --user-data-dir="$profile" --screenshot="$work/$name.png" "file://$work/$name.html" >/dev/null 2>&1
  rm -rf "$profile"
}

render light '10px rgba(0,0,0,0.08)'
render dark '0 transparent'
render tile '10px rgba(0,0,0,0.08)'

size() { sips -s format png -z "$2" "$2" "$work/$1.png" --out "$3" >/dev/null; }
for s in 16 24 32; do size light "$s" "$out/action-light-$s.png"; size dark "$s" "$out/action-dark-$s.png"; done
for s in 16 24 32 48 128; do size tile "$s" "$out/mark-$s.png"; done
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
