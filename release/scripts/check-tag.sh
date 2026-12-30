#!/usr/bin/env bash
# Fails when a Git tag exists and identifies another commit. A missing tag passes, unless a third
# argument requires it.
#
# Usage: check-tag.sh <tag> <commit> [required]
set -euo pipefail

: "${GH_TOKEN:?}"
: "${GITHUB_REPOSITORY:?}"

tag="$1"
expected="$2"
found="$(gh api "repos/${GITHUB_REPOSITORY}/git/matching-refs/tags/$tag" |
  jq -r --arg ref "refs/tags/$tag" '.[] | select(.ref == $ref) | .ref')"
if [[ -z "$found" ]]; then
  if [[ -z "${3:-}" ]]; then exit 0; fi
  printf 'Release tag %s does not exist.\n' "$tag" >&2
  exit 1
fi
commit="$(gh api "repos/${GITHUB_REPOSITORY}/commits/$tag" --jq '.sha')"
if [[ "$commit" != "$expected" ]]; then
  printf 'Release tag %s identifies commit %s, expected %s.\n' "$tag" "$commit" "$expected" >&2
  exit 1
fi
