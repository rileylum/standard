---
id: oxlint:eslint/max-depth
fix: Flatten the nesting: return early, or move the inner loop or block into a named function.
adr: size-limits
since: 0.1.0
---

# oxlint:eslint/max-depth

oxlint's built-in `max-depth`, set to `max: 4`.

**What it catches:** blocks nested more than 4 deep.

**Fix:** Flatten the nesting: return early, or move the inner loop or block into a named function.

**Baselinable:** yes (`check --save-baseline --rule oxlint:eslint/max-depth --adr docs/adr/<name>.md`), with an ADR saying why.

**Why:** [size-limits](../../../adr/size-limits.md).
