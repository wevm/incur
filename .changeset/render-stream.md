---
'incur': patch
---

Fixed `render` running on a buffered stream, whose data is the array of chunks, not the command's output.
