---
id: oxlint:eslint/max-params
fix: Take fewer parameters: group the ones that travel together into a named type, or move some into the service the function belongs to.
adr: size-limits
since: 0.1.0
---

# oxlint:eslint/max-params

oxlint's built-in `max-params`, set to `max: 4`.

**What it catches:** a function with more than 4 parameters.

**Fix:** Take fewer parameters: group the ones that travel together into a named type, or move some into the service the function belongs to.

**Baselinable:** yes (`check --save-baseline --rule oxlint:eslint/max-params --adr docs/adr/<name>.md`), with an ADR saying why.

**Why:** [size-limits](../../../adr/size-limits.md).
