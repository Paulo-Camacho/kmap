#!/usr/bin/env bash
# Export the exact four preview keycaps, including the transparent margins.
set -euo pipefail
cd "$(dirname "$0")/.."
node --input-type=module -e 'import { logoSvg } from "./tools/keymap-studio/wordmark.js"; process.stdout.write(logoSvg())' >icon.svg
rsvg-convert --zoom=16 icon.svg -o icon.png
