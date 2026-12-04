---
id: effect:experimentalApiUsage
fix: Use a stable API instead, or record the dependency on the experimental one in an ADR.
adr: effect-stack
since: 0.1.0
---

# effect:experimentalApiUsage

Reported by `effect-tsgo diagnostics` at **warning** severity (the @effect/tsgo 0.74.1 default, kept by `tsconfig/base.json`).

**What it catches:** Warns when using an API marked @stability experimental.

**Fix:** Use a stable API instead, or record the dependency on the experimental one in an ADR.

**Baselinable:** Yes: `check --save-baseline --rule effect:experimentalApiUsage --adr docs/adr/<name>.md`, with an ADR saying why.

**Why:** [effect-stack](../../adr/effect-stack.md).
