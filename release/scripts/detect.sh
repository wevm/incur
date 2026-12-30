#!/usr/bin/env bash
# Finds the language of the CLI in the working directory, and the inputs that depend on it.
set -euo pipefail

: "${GITHUB_OUTPUT:?}"

fail() {
  printf '%s\n' "$1" >&2
  exit 1
}

entry="${ENTRY:-}"
language="${REQUESTED_LANGUAGE:-}"
directory="${entry:-.}"
if [[ ! -d "$directory" ]]; then directory="$(dirname "$directory")"; fi

is_typescript() {
  if [[ -z "$entry" ]]; then
    [[ -f src/bin.ts ]]
  elif [[ -d "$entry" ]]; then
    [[ -f "$entry/cli.ts" ]] || jq -e '.bin' "$entry/package.json" &> /dev/null
  else
    [[ "$entry" =~ \.[cm]?[jt]sx?$ ]]
  fi
}

if [[ -z "$language" ]] && ! is_typescript; then
  found=()
  if [[ -f workspace.blood || -f package.blood ]]; then found+=(blood); fi
  if [[ -f "$directory/pyproject.toml" ]]; then found+=(python); fi
  if [[ -f "$directory/Cargo.toml" ]]; then found+=(rust); fi
  if [[ -f "$directory/build.zig" ]]; then found+=(zig); fi
  if [[ "${#found[@]}" -gt 1 ]]; then fail "Found several languages: ${found[*]}. Set language."; fi
  language="${found[0]:-}"
fi

case "${language:=typescript}" in
  typescript) entry="${entry:-./src/bin.ts}" version_file='package.json' ;;
  blood) entry="${entry:-app.main}" version_file='src/version.blood' ;;
  python) version_file="$directory/pyproject.toml" ;;
  rust) version_file="$directory/Cargo.toml" ;;
  zig) version_file="$directory/build.zig.zon" ;;
  *) fail "Unsupported language: $language. Expected typescript, blood, python, rust, or zig." ;;
esac

{
  printf 'directory=%s\n' "$directory"
  printf 'entry=%s\n' "${entry:-.}"
  printf 'language=%s\n' "$language"
  printf 'version_file=%s\n' "${VERSION_FILE:-$version_file}"
} | tee -a "$GITHUB_OUTPUT"
