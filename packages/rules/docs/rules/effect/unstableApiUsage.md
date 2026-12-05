---
id: effect:unstableApiUsage
fix: Use a stable API instead, or record the dependency on the unstable one in an ADR; the exact effect pin covers unstable changes.
adr: effect-stack
since: 0.1.0
---

# effect:unstableApiUsage

Reported by `effect-tsgo diagnostics` at **warning** severity (the @effect/tsgo 0.74.1 default, kept by `tsconfig/base.json`).

**What it catches:** Warns when using an API marked @stability unstable.

**Fix:** Use a stable API instead, or record the dependency on the unstable one in an ADR; the exact effect pin covers unstable changes.

**Baselinable:** Yes: `check --save-baseline --rule effect:unstableApiUsage --adr docs/adr/<name>.md`, with an ADR saying why.

**Why:** [effect-stack](../../adr/effect-stack.md).
