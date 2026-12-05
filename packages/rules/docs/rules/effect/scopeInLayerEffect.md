---
id: effect:scopeInLayerEffect
fix: Build the layer with Layer.scoped (or provide the Scope) when its constructor needs a Scope.
adr: effect-stack
since: 0.1.0
---

# effect:scopeInLayerEffect

Reported by `effect-tsgo diagnostics` at **warning** severity (the @effect/tsgo 0.74.1 default, kept by `tsconfig/base.json`).

**What it catches:** Suggests using Layer.scoped instead of Layer.effect when Scope is in requirements.

**Fix:** Build the layer with Layer.scoped (or provide the Scope) when its constructor needs a Scope.

**Baselinable:** Yes: `check --save-baseline --rule effect:scopeInLayerEffect --adr docs/adr/<name>.md`, with an ADR saying why.

**Why:** [effect-stack](../../adr/effect-stack.md).
