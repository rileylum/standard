---
id: effect:classSelfMismatch
fix: Make the class's Self type argument the class itself, e.g. class Foo extends Context.Service<Foo, ...>.
adr: effect-stack
since: 0.1.0
---

# effect:classSelfMismatch

Reported by `effect-tsgo diagnostics` at **error** severity (the @effect/tsgo 0.74.1 default, kept by `tsconfig/base.json`).

**What it catches:** Ensures Self type parameter matches the class name in Context/Service/Tag/Schema classes.

**Fix:** Make the class's Self type argument the class itself, e.g. class Foo extends Context.Service<Foo, ...>.

**Baselinable:** No: Effect errors are never baselined.

**Why:** [effect-stack](../../adr/effect-stack.md).
