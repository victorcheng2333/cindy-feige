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

# Lucide "dog" (https://lucide.dev/icons/dog), ISC License, Copyright (c) Lucide Contributors.
# Line drawing only, no fills.
dog='<g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11.25 16.25h1.5L12 17z"/><path d="M16 14v.5"/><path d="M4.42 11.247A13.2 13.2 0 0 0 4 14.556C4 18.728 7.582 21 12 21s8-2.272 8-6.444a11.7 11.7 0 0 0-.493-3.309"/><path d="M8 14v.5"/><path d="M8.5 8.5c-.384 1.05-1.083 2.028-2.344 2.5-1.931.722-3.576-.297-3.656-1-.113-.994 1.177-6.53 4-7 1.923-.321 3.651.845 3.651 2.235A7.5 7.5 0 0 1 14 5.277c0-1.39 1.844-2.598 3.767-2.277 2.823.47 4.113 6.006 4 7-.08.703-1.725 1.722-3.656 1-1.261-.472-1.855-1.45-2.239-2.5"/></g>'

render() { # name glyph color tile
  local body
  if [ "${4:-}" = tile ]; then
    body="<div style=\"width:512px;height:512px;border-radius:112px;background:#fafaf9;box-shadow:inset 0 0 0 8px #e5e5e3;display:grid;place-items:center;color:#262626\"><svg viewBox=\"0 0 24 24\" width=\"370\" height=\"370\">$2</svg></div>"
  else
    body="<svg viewBox=\"1.5 1.5 21 21\" width=\"512\" height=\"512\" style=\"color:$3;display:block\">$2</svg>"
  fi
  # Thicker lines at toolbar sizes so the puppy stays crisp at 16 px.
  local weight=2.1; [ "${4:-}" = tile ] && weight=2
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
