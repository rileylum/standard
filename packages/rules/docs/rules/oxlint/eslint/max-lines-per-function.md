---
id: oxlint:eslint/max-lines-per-function
fix: Split the function into named steps of at most 80 lines each; blank lines and comments don't count.
adr: size-limits
since: 0.1.0
---

# oxlint:eslint/max-lines-per-function

oxlint's built-in `max-lines-per-function`, set to `max: 80` with `skipBlankLines` and `skipComments`.

**What it catches:** a function longer than 80 lines, not counting blank lines and comments.

**Fix:** Split the function into named steps of at most 80 lines each; blank lines and comments don't count.

**Baselinable:** yes (`check --save-baseline --rule oxlint:eslint/max-lines-per-function --adr docs/adr/<name>.md`), with an ADR saying why.

**Why:** [size-limits](../../../adr/size-limits.md).
