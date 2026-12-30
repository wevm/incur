#!/usr/bin/env bash
# Installs the Rust toolchain of the project in the working directory, with the targets that this
# computer can link.
set -euo pipefail

case "$(uname -s)" in
  Darwin) targets=(aarch64-apple-darwin x86_64-apple-darwin) ;;
  Linux) targets=(aarch64-unknown-linux-musl x86_64-unknown-linux-musl) ;;
  *)
    printf 'Unsupported computer: %s.\n' "$(uname -s)" >&2
    exit 1
    ;;
esac

rustup show active-toolchain 2> /dev/null || rustup toolchain install
rustup target add "${targets[@]}"
