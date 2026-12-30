#!/usr/bin/env bash
# Installs the Zig version that a build.zig.zon names in `minimum_zig_version`.
#
# Usage: setup-zig.sh <build.zig.zon>
set -euo pipefail

: "${GITHUB_PATH:?}"
: "${RUNNER_TEMP:?}"

version="$(sed -n 's/^[[:space:]]*\.minimum_zig_version = "\([0-9.]*\)".*/\1/p' "$1")"
if [[ -z "$version" ]]; then
  printf '%s does not name a released minimum_zig_version.\n' "$1" >&2
  exit 1
fi
case "$(uname -sm)" in
  'Darwin arm64') host='aarch64-macos' ;;
  'Darwin x86_64') host='x86_64-macos' ;;
  'Linux aarch64') host='aarch64-linux' ;;
  'Linux x86_64') host='x86_64-linux' ;;
  *)
    printf 'Unsupported computer: %s.\n' "$(uname -sm)" >&2
    exit 1
    ;;
esac

release="$(curl -fsSL --retry 3 https://ziglang.org/download/index.json |
  jq -er --arg version "$version" --arg host "$host" '.[$version][$host] | "\(.shasum) \(.tarball)"')"
read -r checksum url <<< "$release"
curl -fsSL --retry 3 -o "$RUNNER_TEMP/zig.tar.xz" "$url"
printf '%s  %s\n' "$checksum" "$RUNNER_TEMP/zig.tar.xz" | shasum -a 256 --check
mkdir -p "$RUNNER_TEMP/zig"
tar xJf "$RUNNER_TEMP/zig.tar.xz" -C "$RUNNER_TEMP/zig" --strip-components 1
printf '%s\n' "$RUNNER_TEMP/zig" >> "$GITHUB_PATH"
