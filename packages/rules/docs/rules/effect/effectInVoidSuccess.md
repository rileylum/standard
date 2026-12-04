---
id: effect:effectInVoidSuccess
fix: Yield or flatten the inner Effect so it runs; don't return an Effect from a step whose result is discarded.
adr: effect-stack
since: 0.1.0
---

# effect:effectInVoidSuccess

Reported by `effect-tsgo diagnostics` at **warning** severity (the @effect/tsgo 0.74.1 default, kept by `tsconfig/base.json`).

**What it catches:** Detects nested Effects in void success channels that may cause unexecuted effects.

**Fix:** Yield or flatten the inner Effect so it runs; don't return an Effect from a step whose result is discarded.

**Baselinable:** Yes: `check --save-baseline --rule effect:effectInVoidSuccess --adr docs/adr/<name>.md`, with an ADR saying why.

**Why:** [effect-stack](../../adr/effect-stack.md).
