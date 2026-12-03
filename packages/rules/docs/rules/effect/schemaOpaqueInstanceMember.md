---
id: effect:schemaOpaqueInstanceMember
fix: Move the member out of the Schema.Opaque class, into a module function.
adr: effect-stack
since: 0.1.0
---

# effect:schemaOpaqueInstanceMember

Reported by `effect-tsgo diagnostics` at **error** severity (the @effect/tsgo 0.74.1 default, kept by `tsconfig/base.json`).

**What it catches:** Disallows instance members in classes extending Schema.Opaque.

**Fix:** Move the member out of the Schema.Opaque class, into a module function.

**Baselinable:** No: Effect errors are never baselined.

**Why:** [effect-stack](../../adr/effect-stack.md).
