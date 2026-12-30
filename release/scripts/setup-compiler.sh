#!/usr/bin/env bash
# Installs the compiler of a language on Linux or macOS, and Zig for those that link with it.
#
# Usage: setup-compiler.sh <language> <project directory>
set -euo pipefail

: "${GITHUB_PATH:?}"
: "${RUNNER_TEMP:?}"

language="$1"
cd "$2"

fail() {
  printf '%s\n' "$1" >&2
  exit 1
}

system="$(uname -s)"
case "$(uname -m)" in
  aarch64 | arm64) arch='aarch64' ;;
  *) arch='x86_64' ;;
esac

# Usage: install <name> <url> <sha256> [tar option...]
install() {
  local directory="$RUNNER_TEMP/$1" archive="$RUNNER_TEMP/${2##*/}"
  curl -fsSL --retry 3 -o "$archive" "$2"
  printf '%s  %s\n' "$3" "$archive" | shasum -a 256 --check
  mkdir -p "$directory"
  tar xf "$archive" -C "$directory" "${@:4}"
  printf '%s\n' "$directory" >> "$GITHUB_PATH"
}

install_zig() {
  local host="$arch-linux" release checksum url
  if [[ "$system" == 'Darwin' ]]; then host="$arch-macos"; fi
  release="$(curl -fsSL --retry 3 https://ziglang.org/download/index.json |
    jq -er --arg version "$1" --arg host "$host" '.[$version][$host] | "\(.shasum) \(.tarball)"')"
  read -r checksum url <<< "$release"
  install zig "$url" "$checksum" --strip-components 1
}

case "$language" in
  blood)
    manifest='workspace.blood'
    if [[ ! -f "$manifest" ]]; then manifest='package.blood'; fi
    version="$(sed -n 's/^[[:space:]]*toolchain: "\([0-9]*\.[0-9]*\.[0-9]*\)".*/\1/p' "$manifest")"
    if [[ -z "$version" ]]; then fail "$manifest does not name one released toolchain."; fi
    case "$system-$arch" in
      Darwin-aarch64) host='macos-arm64' ;;
      Linux-aarch64) host='linux-arm64' ;;
      Linux-x86_64) host='linux-x86_64' ;;
      *) fail "Blood does not support this computer: $system $arch." ;;
    esac
    # A project can name a release of a fork, such as wevm/blood@dev-wevm-5891e78d5600.
    release="anomalyco/blood@v$version"
    if [[ -f .blood-release ]]; then release="$(< .blood-release)"; fi
    if [[ ! "$release" =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+@[A-Za-z0-9._-]+$ ]]; then
      fail '.blood-release does not name one release, such as owner/repository@tag.'
    fi
    archive="blood-$version-$host.tar.gz"
    url="https://github.com/${release%@*}/releases/download/${release#*@}"
    checksum="$(curl -fsSL --retry 3 "$url/SHA256SUMS.txt" |
      awk -v name="$archive" '{ sub(/^\*/, "", $2) } $2 == name { print $1 }')"
    install blood "$url/$archive" "$checksum"
    install_zig 0.17.1
    ;;
  python) curl -LsSf https://astral.sh/uv/0.12.9/install.sh | sh ;;
  rust)
    rustup show active-toolchain 2> /dev/null || rustup toolchain install
    rustup target add {aarch64,x86_64}-{apple-darwin,unknown-linux-musl}
    case "$system-$arch" in
      Darwin-aarch64)
        host='aarch64-apple-darwin'
        checksum='3d4840346b8dbb613e8aebc1acaac98ce5f34925d305d3f46f1305e19ad7e3e0'
        ;;
      Darwin-x86_64)
        host='x86_64-apple-darwin'
        checksum='5e6c6f33239b0c22ec2ef168067f93b3dfbb37c4235fde44ec8490bc4186971f'
        ;;
      Linux-aarch64)
        host='aarch64-unknown-linux-gnu'
        checksum='87ebabb438bd71cc31c1a8602dd9e1d7c227f84aa120f85d57b3477d3bab9c38'
        ;;
      *)
        host='x86_64-unknown-linux-musl'
        checksum='20a4b392889ff06823585df5df214db0ba10d083763efe2aa52f097f3fbb6715'
        ;;
    esac
    url='https://github.com/rust-cross/cargo-zigbuild/releases/download/v0.25.1'
    install cargo-zigbuild "$url/cargo-zigbuild-$host.tar.xz" "$checksum" --strip-components 1
    install_zig 0.17.1
    ;;
  zig)
    version="$(sed -n 's/^[[:space:]]*\.minimum_zig_version = "\([0-9.]*\)".*/\1/p' build.zig.zon)"
    if [[ -z "$version" ]]; then fail 'build.zig.zon does not name a released minimum_zig_version.'; fi
    install_zig "$version"
    ;;
  *) fail "Unsupported language: $language." ;;
esac
