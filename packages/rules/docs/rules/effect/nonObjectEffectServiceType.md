---
id: effect:nonObjectEffectServiceType
fix: Make the service's type an object of methods and values, not a primitive.
adr: effect-stack
since: 0.1.0
---

# effect:nonObjectEffectServiceType

Reported by `effect-tsgo diagnostics` at **error** severity (the @effect/tsgo 0.74.1 default, kept by `tsconfig/base.json`).

**What it catches:** Ensures Effect.Service types are objects, not primitives.

**Fix:** Make the service's type an object of methods and values, not a primitive.

**Baselinable:** No: Effect errors are never baselined.

**Why:** [effect-stack](../../adr/effect-stack.md).
