#!/usr/bin/env bash
# Builds the programs of this computer from the project in the working directory. With RELEASE_TAG,
# it also packages the programs in PREBUILT and generates the installer.
set -euo pipefail

: "${BINARY_ENTRY:?}"
: "${BINARY_OUTPUT:?}"
: "${GITHUB_REPOSITORY:?}"
: "${VERSION:?}"
: "${VERSION_FILE:?}"

scripts="$(cd "$(dirname "$0")" && pwd)"
incur="$(cd "$scripts/../.." && pwd)"

# These compilers cannot embed a version, so the source has to declare the released one.
bash "$scripts/version.sh" "$VERSION_FILE" "$VERSION"

args=(--json build "$BINARY_ENTRY" --output "$BINARY_OUTPUT" --version "$VERSION")
if [[ -n "${BINARY_NAME:-}" ]]; then args+=(--name "$BINARY_NAME"); fi
if [[ -n "${PREBUILT:-}" ]]; then args+=(--prebuilt "$PREBUILT"); fi
if [[ -n "${RELEASE_TAG:-}" ]]; then
  args+=(--installer --repository "$GITHUB_REPOSITORY" --tag "$RELEASE_TAG")
fi
"$incur/node_modules/.bin/tsx" "$incur/src/cli/index.ts" "${args[@]}"
