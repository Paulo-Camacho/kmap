#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"

# Battery levels on macOS come from a CoreBluetooth helper (battery_mac.py) that
# needs pyobjc. Install it once into a private venv; the studio works without it.
if [[ "$(uname)" == "Darwin" && ! -x "$here/.venv/bin/python" ]]; then
  echo "Installing the Bluetooth battery helper (one time)..."
  if python3 -m venv "$here/.venv" &&
     "$here/.venv/bin/pip" install --quiet --disable-pip-version-check pyobjc-framework-CoreBluetooth; then
    echo "Done. macOS may ask to allow Bluetooth for your terminal: allow it to see battery levels."
  else
    rm -rf "$here/.venv"
    echo "Battery helper install failed; continuing without battery levels." >&2
  fi
fi

exec python3 "$here/serve.py" --open "$@"
