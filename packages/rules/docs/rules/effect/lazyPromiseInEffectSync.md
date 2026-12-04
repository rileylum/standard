---
id: effect:lazyPromiseInEffectSync
fix: Use Effect.promise or Effect.tryPromise for code that returns a Promise, not Effect.sync.
adr: effect-stack
since: 0.1.0
---

# effect:lazyPromiseInEffectSync

Reported by `effect-tsgo diagnostics` at **warning** severity (the @effect/tsgo 0.74.1 default, kept by `tsconfig/base.json`).

**What it catches:** Warns when Effect.sync lazily returns a Promise instead of using an async Effect constructor.

**Fix:** Use Effect.promise or Effect.tryPromise for code that returns a Promise, not Effect.sync.

**Baselinable:** Yes: `check --save-baseline --rule effect:lazyPromiseInEffectSync --adr docs/adr/<name>.md`, with an ADR saying why.

**Why:** [effect-stack](../../adr/effect-stack.md).
