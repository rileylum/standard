---
id: effect:globalErrorInEffectFailure
fix: Fail with a Schema.TaggedError instead of the global Error.
adr: effect-stack
since: 0.1.0
---

# effect:globalErrorInEffectFailure

Reported by `effect-tsgo diagnostics` at **warning** severity (the @effect/tsgo 0.74.1 default, kept by `tsconfig/base.json`).

**What it catches:** Warns when the global Error type is used in an Effect failure channel.

**Fix:** Fail with a Schema.TaggedError instead of the global Error.

**Baselinable:** Yes: `check --save-baseline --rule effect:globalErrorInEffectFailure --adr docs/adr/<name>.md`, with an ADR saying why.

**Why:** [effect-stack](../../adr/effect-stack.md).
