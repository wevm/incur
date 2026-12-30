#!/usr/bin/env bash
# Reads or replaces the version in a source file or manifest: the first line such as
# `version = "1.2.3"`, `.version = "1.2.3"`, or `pub const VERSION: str = "1.2.3"`.
#
# Usage: version.sh <file> [new-version]
set -euo pipefail

file="$1"
new="${2:-}"
declaration='^[[:space:]]*((pub|priv)[[:space:]]+)?(const[[:space:]]+)?\.?(version|VERSION)[^"]*"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)"'

if [[ ! -f "$file" ]]; then
  printf 'Version file does not exist: %s.\n' "$file" >&2
  exit 1
fi
line="$(grep -nEm1 "$declaration" "$file" || true)"
if [[ -z "$line" ]]; then
  printf 'No stable semantic version is declared in %s.\n' "$file" >&2
  exit 1
fi

if [[ -z "$new" ]]; then
  cut -d '"' -f 2 <<< "$line"
elif [[ "$new" =~ ^[0-9A-Za-z.-]+$ ]]; then
  sed -i.bak "${line%%:*}s/\"[^\"]*\"/\"$new\"/" "$file"
  rm "$file.bak"
else
  printf 'Invalid version: %s.\n' "$new" >&2
  exit 1
fi
