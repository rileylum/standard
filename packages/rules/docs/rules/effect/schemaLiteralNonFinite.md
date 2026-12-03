---
id: effect:schemaLiteralNonFinite
fix: Use a finite number in the Schema literal.
adr: effect-stack
since: 0.1.0
---

# effect:schemaLiteralNonFinite

Reported by `effect-tsgo diagnostics` at **error** severity (the @effect/tsgo 0.74.1 default, kept by `tsconfig/base.json`).

**What it catches:** Reports statically known non-finite numbers passed to Schema literal constructors.

**Fix:** Use a finite number in the Schema literal.

**Baselinable:** No: Effect errors are never baselined.

**Why:** [effect-stack](../../adr/effect-stack.md).
