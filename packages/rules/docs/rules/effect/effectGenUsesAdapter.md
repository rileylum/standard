---
id: effect:effectGenUsesAdapter
fix: Drop the adapter parameter from Effect.gen and yield* effects directly.
adr: effect-stack
since: 0.1.0
---

# effect:effectGenUsesAdapter

Reported by `effect-tsgo diagnostics` at **warning** severity (the @effect/tsgo 0.74.1 default, kept by `tsconfig/base.json`).

**What it catches:** Warns when using the deprecated adapter parameter in Effect.gen.

**Fix:** Drop the adapter parameter from Effect.gen and yield* effects directly.

**Baselinable:** Yes: `check --save-baseline --rule effect:effectGenUsesAdapter --adr docs/adr/<name>.md`, with an ADR saying why.

**Why:** [effect-stack](../../adr/effect-stack.md).
