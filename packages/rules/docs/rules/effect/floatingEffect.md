---
id: effect:floatingEffect
fix: Yield it with yield*, assign it, or pass it on: an Effect that is created and dropped never runs.
adr: effect-stack
since: 0.1.0
---

# effect:floatingEffect

Reported by `effect-tsgo diagnostics` at **error** severity (the @effect/tsgo 0.74.1 default, kept by `tsconfig/base.json`).

**What it catches:** Detects Effect values that are neither yielded nor assigned.

**Fix:** Yield it with yield*, assign it, or pass it on: an Effect that is created and dropped never runs.

**Baselinable:** No: Effect errors are never baselined.

**Why:** [effect-stack](../../adr/effect-stack.md).
