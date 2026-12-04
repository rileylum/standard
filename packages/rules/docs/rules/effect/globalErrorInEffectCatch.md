---
id: effect:globalErrorInEffectCatch
fix: Map the caught value to a Schema.TaggedError instead of the global Error.
adr: effect-stack
since: 0.1.0
---

# effect:globalErrorInEffectCatch

Reported by `effect-tsgo diagnostics` at **warning** severity (the @effect/tsgo 0.74.1 default, kept by `tsconfig/base.json`).

**What it catches:** Warns when catch callbacks return global Error type instead of typed errors.

**Fix:** Map the caught value to a Schema.TaggedError instead of the global Error.

**Baselinable:** Yes: `check --save-baseline --rule effect:globalErrorInEffectCatch --adr docs/adr/<name>.md`, with an ADR saying why.

**Why:** [effect-stack](../../adr/effect-stack.md).
