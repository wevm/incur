#!/usr/bin/env bash
# Installs the Blood version that the workspace.blood or package.blood of a project names.
#
# Usage: setup-blood.sh <project directory>
set -euo pipefail

: "${GITHUB_PATH:?}"
: "${RUNNER_TEMP:?}"

manifest="$1/workspace.blood"
if [[ ! -f "$manifest" ]]; then manifest="$1/package.blood"; fi
version="$(sed -n 's/^[[:space:]]*toolchain: "\([0-9]*\.[0-9]*\.[0-9]*\)".*/\1/p' "$manifest")"
if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  printf '%s does not name one released toolchain.\n' "$manifest" >&2
  exit 1
fi
case "$(uname -sm)" in
  'Darwin arm64') host='macos-arm64' ;;
  'Linux aarch64') host='linux-arm64' ;;
  'Linux x86_64') host='linux-x86_64' ;;
  *)
    printf 'Unsupported computer: %s.\n' "$(uname -sm)" >&2
    exit 1
    ;;
esac

archive="blood-$version-$host.tar.gz"
url="https://github.com/anomalyco/blood/releases/download/v$version"
curl -fsSL --retry 3 -o "$RUNNER_TEMP/$archive" "$url/$archive"
curl -fsSL --retry 3 -o "$RUNNER_TEMP/blood-sums.txt" "$url/SHA256SUMS.txt"
checksum="$(awk -v name="$archive" '{ sub(/^\*/, "", $2) } $2 == name { print $1 }' "$RUNNER_TEMP/blood-sums.txt")"
printf '%s  %s\n' "$checksum" "$RUNNER_TEMP/$archive" | shasum -a 256 --check
mkdir -p "$RUNNER_TEMP/blood"
tar xzf "$RUNNER_TEMP/$archive" -C "$RUNNER_TEMP/blood"
printf '%s\n' "$RUNNER_TEMP/blood" >> "$GITHUB_PATH"
