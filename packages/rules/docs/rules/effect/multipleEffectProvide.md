---
id: effect:multipleEffectProvide
fix: Merge the layers and call Effect.provide once.
adr: effect-stack
since: 0.1.0
---

# effect:multipleEffectProvide

Reported by `effect-tsgo diagnostics` at **warning** severity (the @effect/tsgo 0.74.1 default, kept by `tsconfig/base.json`).

**What it catches:** Warns against chaining Effect.provide calls which can cause service lifecycle issues.

**Fix:** Merge the layers and call Effect.provide once.

**Baselinable:** Yes: `check --save-baseline --rule effect:multipleEffectProvide --adr docs/adr/<name>.md`, with an ADR saying why.

**Why:** [effect-stack](../../adr/effect-stack.md).
