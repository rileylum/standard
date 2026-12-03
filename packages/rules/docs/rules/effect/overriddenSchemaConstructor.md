---
id: effect:overriddenSchemaConstructor
fix: Remove the constructor override from the Schema class; add a static factory instead.
adr: effect-stack
since: 0.1.0
---

# effect:overriddenSchemaConstructor

Reported by `effect-tsgo diagnostics` at **error** severity (the @effect/tsgo 0.74.1 default, kept by `tsconfig/base.json`).

**What it catches:** Prevents overriding constructors in Schema classes which breaks decoding behavior.

**Fix:** Remove the constructor override from the Schema class; add a static factory instead.

**Baselinable:** No: Effect errors are never baselined.

**Why:** [effect-stack](../../adr/effect-stack.md).
