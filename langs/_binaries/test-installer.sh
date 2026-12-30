#!/bin/sh
# Runs a generated install.sh against local release files, the way a user of this computer would.
#
# Usage: test-installer.sh <release-directory> <install-directory>
#
# A stand-in for curl reads the release from the directory, because the release may not be public
# yet. The installed program stays in the install directory.
set -eu

: "${BINARY_NAME:?}"
: "${EXPECTED_VERSION:?}"
: "${GITHUB_REPOSITORY:?}"
: "${RELEASE_TAG:?}"

release=$(cd "$1" && pwd)
mkdir -p "$2"
install_dir=$(cd "$2" && pwd)
program="$install_dir/$BINARY_NAME"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

fail() {
  printf '%s\n' "$1" >&2
  exit 1
}

mkdir "$work/bin"
cat > "$work/bin/curl" <<'CURL'
#!/bin/sh
output=''
while [ $# -gt 1 ]; do
  if [ "$1" = --output ]; then
    output=$2
    shift
  fi
  shift
done
if [ "${1%/*}" != "https://github.com/$GITHUB_REPOSITORY/releases/download/$RELEASE_TAG" ]; then
  printf 'Unexpected address: %s.\n' "$1" >&2
  exit 1
fi
cp "$RELEASE/${1##*/}" "$output"
CURL
chmod +x "$work/bin/curl"

install() {
  RELEASE="$1" INSTALL_DIR="$install_dir" PATH="$work/bin:$PATH" sh "$release/install.sh"
}

# An older program stays in place when the download is damaged.
printf '#!/bin/sh\necho 0.0.0\n' > "$program"
chmod +x "$program"
mkdir "$work/damaged"
cp "$release/SHA256SUMS" "$work/damaged"
for file in "$release"/*.gz; do
  { cat "$file"; echo damaged; } > "$work/damaged/${file##*/}"
done
if install "$work/damaged" 2> "$work/error"; then fail 'The installer accepts a damaged download.'; fi
grep -q 'SHA-256 checksum mismatch' "$work/error" || fail "Unexpected error: $(cat "$work/error")"
[ "$("$program" --version)" = 0.0.0 ] || fail 'A damaged download replaces the program.'

install "$release"
version=$("$program" --version)
[ "$version" = "$EXPECTED_VERSION" ] || fail "Expected version $EXPECTED_VERSION, received $version."
"$program" --help > /dev/null
if [ -n "${SMOKE_COMMAND:-}" ]; then "$program" "$SMOKE_COMMAND"; fi

# A second run replaces the program that is there.
install "$release" > /dev/null
[ "$("$program" --version)" = "$EXPECTED_VERSION" ] || fail 'The installer cannot run twice.'
