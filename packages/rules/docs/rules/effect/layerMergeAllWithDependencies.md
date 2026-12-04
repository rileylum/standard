---
id: effect:layerMergeAllWithDependencies
fix: Provide the dependency with Layer.provide or Layer.provideMerge instead of merging it beside the layer that needs it.
adr: effect-stack
since: 0.1.0
---

# effect:layerMergeAllWithDependencies

Reported by `effect-tsgo diagnostics` at **warning** severity (the @effect/tsgo 0.74.1 default, kept by `tsconfig/base.json`).

**What it catches:** Detects interdependencies in Layer.mergeAll calls where one layer provides a service that another layer requires.

**Fix:** Provide the dependency with Layer.provide or Layer.provideMerge instead of merging it beside the layer that needs it.

**Baselinable:** Yes: `check --save-baseline --rule effect:layerMergeAllWithDependencies --adr docs/adr/<name>.md`, with an ADR saying why.

**Why:** [effect-stack](../../adr/effect-stack.md).
