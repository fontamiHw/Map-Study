#!/usr/bin/env bash
# Serves the app over http://localhost so that every map tile server accepts the requests
# (some refuse pages opened directly from disk), and saves the paths made with "Create Path"
# into the project's "path" folder.
# Usage: map/serve.sh [port]
set -euo pipefail

port="${1:-8000}"
project_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if ! command -v python3 >/dev/null 2>&1; then
  echo "Error: python3 is required." >&2
  exit 1
fi

exec python3 "$project_dir/map/start-webui.py" "$port"
