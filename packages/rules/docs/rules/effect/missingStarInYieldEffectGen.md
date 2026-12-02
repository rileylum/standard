---
id: effect:missingStarInYieldEffectGen
fix: Write yield* instead of yield inside Effect.gen and Effect.fn.
adr: effect-stack
since: 0.1.0
---

# effect:missingStarInYieldEffectGen

Reported by `effect-tsgo diagnostics` at **error** severity (the @effect/tsgo 0.74.1 default, kept by `tsconfig/base.json`).

**What it catches:** Detects bare yield (without *) inside Effect generator scopes.

**Fix:** Write yield* instead of yield inside Effect.gen and Effect.fn.

**Baselinable:** No: Effect errors are never baselined.

**Why:** [effect-stack](../../adr/effect-stack.md).
