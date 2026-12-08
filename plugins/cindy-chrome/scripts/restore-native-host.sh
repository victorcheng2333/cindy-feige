#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
target="$here/plugin/native-host/bin"
base="${CINDY_DATA_DIR:-$HOME/Library/Application Support/Cindy}"
[ -d "$base" ] || base="$HOME/.config/Cindy"
source="$(find "$base/owners" -maxdepth 8 -type d -path '*cindy-brain/_ns/*/my-browser/native-host/bin' 2>/dev/null | head -1)"
if [ -z "$source" ]; then
  echo "No installed Cindy Chrome found under $base. Install Cindy Chrome from the plugin market first." >&2
  exit 1
fi
mkdir -p "$target"
cp -R "$source/." "$target/"
find "$target" -type f -name 'cindy-browser-native*' -exec chmod 755 {} +
echo "Copied native host binaries from: $source"
