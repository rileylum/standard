---
id: effect:outdatedApi
fix: Replace it with its Effect v4 name; the message names the replacement.
adr: effect-stack
since: 0.1.0
---

# effect:outdatedApi

Reported by `effect-tsgo diagnostics` at **warning** severity (the @effect/tsgo 0.74.1 default, kept by `tsconfig/base.json`).

**What it catches:** Detects usage of APIs that have been removed or renamed in Effect v4.

**Fix:** Replace it with its Effect v4 name; the message names the replacement.

**Baselinable:** Yes: `check --save-baseline --rule effect:outdatedApi --adr docs/adr/<name>.md`, with an ADR saying why.

**Why:** [effect-stack](../../adr/effect-stack.md).
