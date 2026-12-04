---
id: effect:effectInFailure
fix: Run the Effect before failing, and fail with its result or a tagged error instead of the Effect itself.
adr: effect-stack
since: 0.1.0
---

# effect:effectInFailure

Reported by `effect-tsgo diagnostics` at **warning** severity (the @effect/tsgo 0.74.1 default, kept by `tsconfig/base.json`).

**What it catches:** Warns when an Effect is used inside an Effect failure channel.

**Fix:** Run the Effect before failing, and fail with its result or a tagged error instead of the Effect itself.

**Baselinable:** Yes: `check --save-baseline --rule effect:effectInFailure --adr docs/adr/<name>.md`, with an ADR saying why.

**Why:** [effect-stack](../../adr/effect-stack.md).
