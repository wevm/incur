#!/usr/bin/env bash
# Creates a GitHub release with every file in a directory. A draft holds the files until the upload
# is complete, so nobody sees a release without its programs.
set -euo pipefail

: "${EXPECTED_COMMIT:?}"
: "${GH_TOKEN:?}"
: "${GITHUB_REPOSITORY:?}"
: "${RELEASE_DIRECTORY:?}"
: "${RELEASE_TAG:?}"
: "${VERSION:?}"

scripts="$(cd "$(dirname "$0")" && pwd)"
releases="repos/${GITHUB_REPOSITORY}/releases"

fail() {
  printf '%s\n' "$1" >&2
  exit 1
}

cd "$RELEASE_DIRECTORY"
assets=()
while read -r _ asset; do assets+=("$asset"); done < SHA256SUMS
if [[ "${#assets[@]}" -eq 0 ]]; then fail 'SHA256SUMS lists no release asset.'; fi
assets+=(SHA256SUMS install.sh)
for file in "${assets[@]}"; do
  if [[ "$file" == */* || ! -f "$file" || ! -s "$file" || -L "$file" ]]; then
    fail "Release asset is not a regular file: ${file}."
  fi
done
if [[ "$(find . -mindepth 1 -maxdepth 1 | wc -l)" -ne "${#assets[@]}" ]]; then
  fail 'The release directory holds a file that SHA256SUMS does not list.'
fi
sha256sum --check --strict SHA256SUMS

# Another run may have released the tag since the plan.
bash "$scripts/check-tag.sh" "$RELEASE_TAG" "$EXPECTED_COMMIT"
tags="$(gh api --paginate "$releases" --jq '.[] | [.draft, .tag_name] | @tsv')"
if cut -f 2 <<< "$tags" | grep -Fxq -- "$RELEASE_TAG"; then
  fail "A release or a draft for ${RELEASE_TAG} already exists."
fi

id="$(gh api "$releases" --method POST \
  --field draft=true \
  --field generate_release_notes=true \
  --raw-field name="$RELEASE_TAG" \
  --raw-field tag_name="$RELEASE_TAG" \
  --raw-field target_commitish="$EXPECTED_COMMIT" \
  --jq '.id')"
if [[ ! "$id" =~ ^[1-9][0-9]*$ ]]; then fail 'The draft release has an invalid identifier.'; fi
# A failed upload leaves nothing behind, so the run can start again.
trap 'gh api "$releases/$id" --method DELETE' EXIT
gh release upload "$RELEASE_TAG" "${assets[@]}" --repo "$GITHUB_REPOSITORY"

# A slow run can finish after a newer one. Only the highest version is the latest release. A suffix
# makes a version lower, and `sort` puts ~ before the end of a line.
prefix="${RELEASE_TAG%"$VERSION"}"
versions="$VERSION"
while IFS=$'\t' read -r draft tag; do
  if [[ "$draft" == 'false' && "$tag" == "$prefix"* && "${tag#"$prefix"}" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-|$) ]]; then
    versions+=$'\n'"${tag#"$prefix"}"
  fi
done <<< "$tags"
newest="$(sed 's/-/~/' <<< "$versions" | LC_ALL=C sort -V | tail -n 1 | sed 's/~/-/')"
latest=false
if [[ "$newest" == "$VERSION" ]]; then latest=true; fi

gh api "$releases/$id" --method PATCH --field draft=false --raw-field make_latest="$latest" > /dev/null
trap - EXIT
bash "$scripts/check-tag.sh" "$RELEASE_TAG" "$EXPECTED_COMMIT" required
printf 'Released %s.\n' "$RELEASE_TAG"
