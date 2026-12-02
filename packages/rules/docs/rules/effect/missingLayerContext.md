---
id: effect:missingLayerContext
fix: Provide the layer's missing requirements, or declare them in the Layer's type.
adr: effect-stack
since: 0.1.0
---

# effect:missingLayerContext

Reported by `effect-tsgo diagnostics` at **error** severity (the @effect/tsgo 0.74.1 default, kept by `tsconfig/base.json`).

**What it catches:** Detects Layer values with unhandled context requirements.

**Fix:** Provide the layer's missing requirements, or declare them in the Layer's type.

**Baselinable:** No: Effect errors are never baselined.

**Why:** [effect-stack](../../adr/effect-stack.md).
