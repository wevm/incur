#!/usr/bin/env bash
# Installs the dependencies of the incur version that this action belongs to.
set -euo pipefail

cd "$(dirname "$0")/../.."
npx --yes "$(jq -r .packageManager package.json)" install --frozen-lockfile --ignore-scripts
