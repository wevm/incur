---
'incur': minor
---

Added `c.meta` to commands and middleware: the `_meta` of the MCP `tools/call` request, without the protocol's envelope keys, so a command can read ids its client sends, such as Claude Code's `claudecode/toolUseId`. The Rust, Python, and Zig ports carry it too.
