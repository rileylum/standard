---
id: oxlint:eslint/max-lines
fix: Split the file: move a cohesive part into its own file in the same module; blank lines and comments don't count.
adr: size-limits
since: 0.1.0
---

# oxlint:eslint/max-lines

oxlint's built-in `max-lines`, set to `max: 400` with `skipBlankLines` and `skipComments`.

**What it catches:** a file longer than 400 lines, not counting blank lines and comments.

**Fix:** Split the file: move a cohesive part into its own file in the same module; blank lines and comments don't count.

**Baselinable:** yes (`check --save-baseline --rule oxlint:eslint/max-lines --adr docs/adr/<name>.md`), with an ADR saying why.

**Why:** [size-limits](../../../adr/size-limits.md).
