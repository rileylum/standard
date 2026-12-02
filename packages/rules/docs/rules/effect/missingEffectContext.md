---
id: effect:missingEffectContext
fix: Provide the missing services with a layer, or declare them in the Effect's requirements type.
adr: effect-stack
since: 0.1.0
---

# effect:missingEffectContext

Reported by `effect-tsgo diagnostics` at **error** severity (the @effect/tsgo 0.74.1 default, kept by `tsconfig/base.json`).

**What it catches:** Detects Effect values with unhandled context requirements.

**Fix:** Provide the missing services with a layer, or declare them in the Effect's requirements type.

**Baselinable:** No: Effect errors are never baselined.

**Why:** [effect-stack](../../adr/effect-stack.md).
