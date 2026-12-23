#!/usr/bin/env bash
# Creates a zip archive of the whole project in the directory the script is run from.
# Usage: ./zip-project.sh [output.zip]
set -euo pipefail

if ! command -v zip >/dev/null 2>&1; then
  echo "Error: 'zip' is not installed (e.g. sudo apt install zip)." >&2
  exit 1
fi

project_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
project_name="$(basename "$project_dir")"
parent_dir="$(dirname "$project_dir")"
output="${1:-$PWD/${project_name}_$(date +%Y%m%d_%H%M%S).zip}"

case "$output" in
  /*) ;;
  *) output="$PWD/$output" ;;
esac

cd "$parent_dir"
zip -r -q "$output" "$project_name" \
  -x "$project_name/.git/*" \
  -x "$project_name/*.zip" \
  -x "*/.DS_Store" \
  -x "$project_name/map/tile/*" \
  -x "$project_name/OpenStreetMap/*" \

echo "Created $output ($(du -h "$output" | cut -f1))"
