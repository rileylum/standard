---
id: effect:promiseInEffectSuccess
fix: Turn the Promise into an Effect with Effect.promise or Effect.tryPromise instead of returning it as a value.
adr: effect-stack
since: 0.1.0
---

# effect:promiseInEffectSuccess

Reported by `effect-tsgo diagnostics` at **warning** severity (the @effect/tsgo 0.74.1 default, kept by `tsconfig/base.json`).

**What it catches:** Detects Promise types in Effect success channels where they are not awaited.

**Fix:** Turn the Promise into an Effect with Effect.promise or Effect.tryPromise instead of returning it as a value.

**Baselinable:** Yes: `check --save-baseline --rule effect:promiseInEffectSuccess --adr docs/adr/<name>.md`, with an ADR saying why.

**Why:** [effect-stack](../../adr/effect-stack.md).
