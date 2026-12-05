---
id: oxlint:eslint/complexity
fix: Split the function: move independent branches into named helpers, or replace a run of cases with a lookup table or Match.
adr: size-limits
since: 0.1.0
---

# oxlint:eslint/complexity

oxlint's built-in `complexity`, set to `max: 12` by the preset.

**What it catches:** a function whose cyclomatic complexity is above 12.

**Fix:** Split the function: move independent branches into named helpers, or replace a run of cases with a lookup table or Match.

**Baselinable:** yes (`check --save-baseline --rule oxlint:eslint/complexity --adr docs/adr/<name>.md`), with an ADR saying why.

**Why:** [size-limits](../../../adr/size-limits.md).
