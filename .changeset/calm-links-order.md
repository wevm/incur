---
'incur': patch
---

Fixed `incur build` for Blood CLIs that Zig links for Linux with the wevm fork of Blood. The build failed on a linker option of `startup.order`.
