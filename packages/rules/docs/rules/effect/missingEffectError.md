---
id: effect:missingEffectError
fix: Handle the missing error types, or declare them in the Effect's error type.
adr: effect-stack
since: 0.1.0
---

# effect:missingEffectError

Reported by `effect-tsgo diagnostics` at **error** severity (the @effect/tsgo 0.74.1 default, kept by `tsconfig/base.json`).

**What it catches:** Detects Effect values with unhandled error types.

**Fix:** Handle the missing error types, or declare them in the Effect's error type.

**Baselinable:** No: Effect errors are never baselined.

**Why:** [effect-stack](../../adr/effect-stack.md).
