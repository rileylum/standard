---
id: effect:effectFnIife
fix: Replace the immediately-called Effect.fn with Effect.gen.
adr: effect-stack
since: 0.1.0
---

# effect:effectFnIife

Reported by `effect-tsgo diagnostics` at **warning** severity (the @effect/tsgo 0.74.1 default, kept by `tsconfig/base.json`).

**What it catches:** Effect.fn or Effect.fnUntraced is called as an IIFE; use Effect.gen instead.

**Fix:** Replace the immediately-called Effect.fn with Effect.gen.

**Baselinable:** Yes: `check --save-baseline --rule effect:effectFnIife --adr docs/adr/<name>.md`, with an ADR saying why.

**Why:** [effect-stack](../../adr/effect-stack.md).
