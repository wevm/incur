#!/usr/bin/env bash
# Prepares an Ubuntu 24.04 x64 computer to link static Blood programs for x64 and ARM64.
set -euo pipefail

: "${GITHUB_ENV:?}"
: "${RUNNER_TEMP:?}"

sudo apt-get update -q
sudo apt-get install -yq --no-install-recommends clang gcc-aarch64-linux-gnu lld

# The runner lists packages for one architecture only, so both come from their own archive.
sysroot="$RUNNER_TEMP/musl"
package='pool/universe/m/musl/musl-dev_1.2.4-2'
curl -fsSL --retry 3 -o "$RUNNER_TEMP/x64.deb" "https://archive.ubuntu.com/ubuntu/${package}_amd64.deb"
curl -fsSL --retry 3 -o "$RUNNER_TEMP/arm64.deb" "https://ports.ubuntu.com/ubuntu-ports/${package}_arm64.deb"
(
  cd "$RUNNER_TEMP"
  sha256sum --check --strict << 'EOF'
4b451ecb6a0f8469883058cf22a807f3bd9cc16d115cc08b7efc35fe8eb44db2  x64.deb
56e4fa8e6fcd2825ca9e262e8807d2038d4a0e91274bd51fce1653b219f5ae92  arm64.deb
EOF
)
dpkg-deb -x "$RUNNER_TEMP/x64.deb" "$sysroot"
dpkg-deb -x "$RUNNER_TEMP/arm64.deb" "$sysroot"

# Clang finds the GCC runtime of this computer only.
runtime="$(dirname "$(aarch64-linux-gnu-gcc -print-libgcc-file-name)")"
mkdir -p "$RUNNER_TEMP/blood-cc"
cat > "$RUNNER_TEMP/blood-cc/clang" << EOF
#!/bin/sh
case " \$* " in
  *aarch64-*) exec /usr/bin/clang -B$runtime -L$runtime "\$@" ;;
  *) exec /usr/bin/clang "\$@" ;;
esac
EOF
chmod +x "$RUNNER_TEMP/blood-cc/clang"

{
  printf 'BLOOD_CC=%s\n' "$RUNNER_TEMP/blood-cc/clang"
  printf 'BLOOD_MUSL_SYSROOT=%s\n' "$sysroot"
} >> "$GITHUB_ENV"
