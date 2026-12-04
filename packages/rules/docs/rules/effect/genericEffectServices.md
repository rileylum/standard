---
id: effect:genericEffectServices
fix: Remove the service's type parameters; make a separate service per type instead.
adr: effect-stack
since: 0.1.0
---

# effect:genericEffectServices

Reported by `effect-tsgo diagnostics` at **warning** severity (the @effect/tsgo 0.74.1 default, kept by `tsconfig/base.json`).

**What it catches:** Prevents services with type parameters that cannot be discriminated at runtime.

**Fix:** Remove the service's type parameters; make a separate service per type instead.

**Baselinable:** Yes: `check --save-baseline --rule effect:genericEffectServices --adr docs/adr/<name>.md`, with an ADR saying why.

**Why:** [effect-stack](../../adr/effect-stack.md).
