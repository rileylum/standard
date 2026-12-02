---
id: effect:missingReturnYieldStar
fix: Write return yield* for an Effect that never succeeds, so TypeScript knows the code after it is unreachable.
adr: effect-stack
since: 0.1.0
---

# effect:missingReturnYieldStar

Reported by `effect-tsgo diagnostics` at **error** severity (the @effect/tsgo 0.74.1 default, kept by `tsconfig/base.json`).

**What it catches:** Suggests using return yield* for Effects that never succeed.

**Fix:** Write return yield* for an Effect that never succeeds, so TypeScript knows the code after it is unreachable.

**Baselinable:** No: Effect errors are never baselined.

**Why:** [effect-stack](../../adr/effect-stack.md).
