#!/usr/bin/env bash
# Decides what release-binaries.yml releases, and refuses untrusted sources.
set -euo pipefail

: "${EVENT_NAME:?}"
: "${GH_TOKEN:?}"
: "${GITHUB_OUTPUT:?}"
: "${GITHUB_REPOSITORY:?}"
: "${LANGUAGE:?}"
: "${PUBLISH:?}"
: "${TIMESTAMP:?}"

scripts="$(cd "$(dirname "$0")" && pwd)"

fail() {
  printf '%s\n' "$1" >&2
  exit 1
}

skip() {
  printf '::notice::%s\n' "$1"
  printf 'release=false\n' >> "$GITHUB_OUTPUT"
  exit 0
}

if [[ "$EVENT_NAME" == 'workflow_run' ]]; then
  # A pull request from a fork can finish a workflow too, and its commit is not trusted.
  if [[ "${RUN_EVENT:-}" != 'push' || "${RUN_REPOSITORY:-}" != "$GITHUB_REPOSITORY" ]]; then
    skip 'The workflow did not run for a push to this repository.'
  fi
  if [[ "${RUN_CONCLUSION:-}" != 'success' ]]; then skip 'The workflow did not succeed.'; fi
fi
if [[ "$PUBLISH" == 'true' && ("${SOURCE_REF:-}" == refs/pull/* || "$EVENT_NAME" == pull_request*) ]]; then
  fail 'Run binary releases from a trusted push or manual workflow, not a pull request.'
fi

version_file="${VERSION_FILE:-}"
if [[ -z "$version_file" ]]; then
  case "$LANGUAGE" in
    blood) fail 'Set version_file to the Blood file that declares the version.' ;;
    python) version_file='pyproject.toml' ;;
    rust) version_file='Cargo.toml' ;;
    zig) version_file='build.zig.zon' ;;
    *) fail "Unsupported language: $LANGUAGE. Expected blood, python, rust, or zig." ;;
  esac
fi
version="$(bash "$scripts/version.sh" "$version_file")"
if [[ "$TIMESTAMP" == 'true' ]]; then
  # The time of the push, so that a second attempt has the same version.
  time="${PUSHED_AT:-now}"
  if [[ "$time" =~ ^[0-9]+$ ]]; then time="@$time"; fi
  version="$version-$(date -u -d "$time" +%Y%m%d%H%M%S)"
fi
tag="${TAG_PREFIX:-}$version"
if [[ ! "$tag" =~ ^([vV]?|(@[A-Za-z0-9][A-Za-z0-9._~-]*/)?[A-Za-z0-9][A-Za-z0-9._~-]*@)[0-9][^@]*$ ]]; then
  fail "Invalid release tag: $tag. Set tag_prefix to v or <package>@."
fi

commit="$(git rev-parse HEAD)"
if [[ "$PUBLISH" == 'true' ]]; then
  visibility="$(gh api "repos/${GITHUB_REPOSITORY}" --jq '.visibility')"
  if [[ "$visibility" != 'public' ]]; then
    fail 'Generated installers support public GitHub repositories only.'
  fi
  published="$(gh api --paginate "repos/${GITHUB_REPOSITORY}/releases" \
    --jq '.[] | select(.draft | not) | .tag_name')"
  if grep -Fxq -- "$tag" <<< "$published"; then skip "$tag is already released."; fi
  bash "$scripts/check-tag.sh" "$tag" "$commit"
fi

{
  printf 'commit=%s\n' "$commit"
  printf 'release=true\n'
  printf 'tag=%s\n' "$tag"
  printf 'version=%s\n' "$version"
  printf 'version_file=%s\n' "$version_file"
} | tee -a "$GITHUB_OUTPUT"
