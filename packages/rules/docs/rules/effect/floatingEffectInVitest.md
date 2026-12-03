---
id: effect:floatingEffectInVitest
fix: Use it.effect from @effect/vitest, or run the Effect, instead of returning it from a plain Vitest callback.
adr: effect-stack
since: 0.1.0
---

# effect:floatingEffectInVitest

Reported by `effect-tsgo diagnostics` at **error** severity (the @effect/tsgo 0.74.1 default, kept by `tsconfig/base.json`).

**What it catches:** Detects Effects returned from non-Effect-aware Vitest callbacks.

**Fix:** Use it.effect from @effect/vitest, or run the Effect, instead of returning it from a plain Vitest callback.

**Baselinable:** No: Effect errors are never baselined.

**Why:** [effect-stack](../../adr/effect-stack.md).
