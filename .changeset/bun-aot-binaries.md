---
'incur': minor
---

`incur build` compiles the build computer's target ahead of time with Bun 1.5's `bun compile`, and bundles other targets with the JIT runtime. Added `--aot` to require ahead-of-time compilation for every selected target and `--no-aot` to turn it off. Each artifact reports `aot`. The release action now defaults to Bun 1.5.0.
