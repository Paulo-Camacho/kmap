#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
workspace="$root/build/west"

init_snapshot() {
  local source="$1"
  local dest="$2"

  rm -rf -- "$dest"
  cp -a -- "$source" "$dest"
  git -C "$dest" init -q -b vendor
  git -C "$dest" add -A
  git -C "$dest" -c user.email=build@localhost -c user.name='ZMK Build' \
    -c commit.gpgsign=false commit -qm 'Vendored snapshot'
}

mkdir -p "$workspace/config" "$workspace/modules/msgs"
init_snapshot "$root/vendor/zmk" "$workspace/zmk"
init_snapshot "$root/vendor/zmk-studio-messages" "$workspace/modules/msgs/zmk-studio-messages"

python3 - "$root" "$workspace" <<'PYTHON'
from pathlib import Path
import sys

root, workspace = map(Path, sys.argv[1:])
manifest = (root / "config/west.yml").read_text()
manifest = manifest.replace("__VENDOR_ZMK_URL__", (workspace / "zmk").as_uri())
manifest = manifest.replace(
    "__VENDOR_STUDIO_MSGS_URL__", (workspace / "modules/msgs/zmk-studio-messages").as_uri()
)
(workspace / "config/west.yml").write_text(manifest)
PYTHON

echo "Vendor workspace ready at $workspace"
