---
'incur': minor
---

Added Blood, Python, Rust, and Zig CLIs to `incur build`: `incur build app.main` (Blood) and `incur build .` (the others) create the same release assets, checksums, and installer as for a TypeScript CLI, and the `release-binaries.yml` reusable workflow builds, tests, and publishes a GitHub release. Added `--prebuilt` to package programs that other computers built.
