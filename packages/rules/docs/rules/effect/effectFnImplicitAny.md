---
id: effect:effectFnImplicitAny
fix: Annotate the parameter types of the Effect.fn callback.
adr: effect-stack
since: 0.1.0
---

# effect:effectFnImplicitAny

Reported by `effect-tsgo diagnostics` at **error** severity (the @effect/tsgo 0.74.1 default, kept by `tsconfig/base.json`).

**What it catches:** Mirrors noImplicitAny for unannotated Effect.fn, Effect.fnUntraced, and Effect.fnUntracedEager callback parameters when no outer contextual function type exists. Requires TS's noImplicitAny: true.

**Fix:** Annotate the parameter types of the Effect.fn callback.

**Baselinable:** No: Effect errors are never baselined.

**Why:** [effect-stack](../../adr/effect-stack.md).
