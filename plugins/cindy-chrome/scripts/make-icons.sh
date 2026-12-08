#!/usr/bin/env bash
# Renders the extension icons (a line-drawn puppy, no fill) from the SVG below.
# Needs macOS sips and a Chrome binary (CHROME_BIN, Playwright's chrome-headless-shell, or Google Chrome).
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
out="$here/plugin/extension/icons"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

chrome="${CHROME_BIN:-}"
if [ -z "$chrome" ]; then
  chrome="$(ls -d "$HOME"/Library/Caches/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-mac-arm64/chrome-headless-shell 2>/dev/null | tail -1 || true)"
fi
[ -n "$chrome" ] || chrome="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"

# OpenMoji 1F436 "dog face", black line version (https://openmoji.org), CC BY-SA 4.0.
# Line drawing only (the eyes are dots); stroke slightly thicker than the original for toolbar sizes.
dog='<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.6"><path fill="currentColor" stroke="none" d="m29.5059,30.1088s-1.8051,1.2424-2.7484.6679c-.9434-.5745-1.2424-1.8051-.6679-2.7484s1.805-1.2424,2.7484-.6679.6679,2.7484.6679,2.7484Z"/><path d="m33.1089,37.006h6.1457c.4011,0,.7634.2397.9203.6089l1.1579,2.7245-2.1792,1.1456c-.6156.3236-1.3654-.0645-1.4567-.754"/><path d="m34.7606,40.763c-.1132.6268-.7757.9895-1.3647.7471l-2.3132-.952,1.0899-2.9035c.1465-.3901.5195-.6486.9362-.6486"/><path d="m30.4364,50.0268s-.7187,8.7934,3.0072,9.9375c2.6459.8125,5.1497.5324,6.0625-.25.875-.75,2.6323-4.4741,1.8267-9.6875"/><path fill="currentColor" stroke="none" d="m44.2636,30.1088s1.805,1.2424,2.7484.6679,1.2424-1.8051.6679-2.7484c-.5745-.9434-1.805-1.2424-2.7484-.6679s-.6679,2.7484-.6679,2.7484Z"/><path d="m25.6245,42.8393c-.475,3.6024,2.2343,5.7505,4.2847,6.8414,1.1968.6367,2.6508.5182,3.7176-.3181l2.581-2.0233,2.581,2.0233c1.0669.8363,2.5209.9548,3.7176.3181,2.0504-1.0909,4.7597-3.239,4.2847-6.8414"/><path d="m19.9509,28.3572c-2.3166,5.1597-.5084,13.0249.119,15.3759.122.4571.0755.9355-.1271,1.3631l-1.9874,4.1937c-.623,1.3146-2.3934,1.5533-3.331.4409-3.1921-3.7871-8.5584-11.3899-6.5486-16.686,7.0625-18.6104,15.8677-18.1429,15.8677-18.1429,2.8453-1.9336,13.1042-6.9375,24.8125.875,0,0,8.6323-1.7175,14.9375,16.9375,1.8036,5.3362-3.4297,12.8668-6.5506,16.6442-.9312,1.127-2.7162.8939-3.3423-.4272l-1.9741-4.1656c-.2026-.4275-.2491-.906-.1271-1.3631.6275-2.3509,2.4356-10.2161.119-15.3759"/><path d="m52.6309,46.4628s-3.0781,6.7216-7.8049,8.2712"/><path d="m19.437,46.969s3.0781,6.0823,7.8049,7.632"/><line x1="36.2078" x2="36.2078" y1="47.3393" y2="44.3093"/></g>'

render() { # name glyph color tile
  local body
  if [ "${4:-}" = tile ]; then
    body="<div style=\"width:512px;height:512px;border-radius:112px;background:#fafaf9;box-shadow:inset 0 0 0 8px #e5e5e3;display:grid;place-items:center;color:#262626\"><svg viewBox=\"6 6 60 60\" width=\"390\" height=\"390\">$2</svg></div>"
  else
    body="<svg viewBox=\"7 7 58 58\" width=\"512\" height=\"512\" style=\"color:$3;display:block\">$2</svg>"
  fi
  # Thicker lines at toolbar sizes so the puppy stays crisp at 16 px.
  local weight=4.2; [ "${4:-}" = tile ] && weight=3.4
  echo "<style>g{stroke-width:${weight}px}</style><body style=\"margin:0;background:transparent\">$body</body>" > "$work/$1.html"
  local profile; profile="$(mktemp -d)"
  "$chrome" --headless --default-background-color=00000000 --hide-scrollbars --force-device-scale-factor=1 \
    --window-size=512,512 --user-data-dir="$profile" --screenshot="$work/$1.png" "file://$work/$1.html" >/dev/null 2>&1
  rm -rf "$profile"
}
render light "$dog" '#262626'
render dark "$dog" '#ececec'
render tile "$dog" '' tile

size() { sips -s format png -z "$2" "$2" "$work/$1.png" --out "$3" >/dev/null; }
for s in 16 24 32; do size light "$s" "$out/action-light-$s.png"; size dark "$s" "$out/action-dark-$s.png"; done
for s in 16 24 32 48 128; do size tile "$s" "$out/mark-$s.png"; done
for s in 16 32 48 128; do cp "$out/mark-$s.png" "$out/$s.png"; done
# The page UI inlines the 128 px mark (see brand-icon.js).
python3 - "$here/plugin/extension/brand-icon.js" "$out/mark-128.png" <<'EOF'
import base64, sys
path, icon = sys.argv[1], sys.argv[2]
lines = open(path, encoding='utf-8').read().split('\n')
i = next(n for n, l in enumerate(lines) if l.startswith('globalThis.CindyBrandIcon='))
lines[i] = "globalThis.CindyBrandIcon='data:image/png;base64," + base64.b64encode(open(icon, 'rb').read()).decode() + "';"
open(path, 'w', encoding='utf-8').write('\n'.join(lines))
EOF
echo "Icons written to $out"
