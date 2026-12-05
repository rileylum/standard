---
id: effect:obsoleteMatchImport
fix: Import Match from effect instead of @effect/match.
adr: effect-stack
since: 0.1.0
---

# effect:obsoleteMatchImport

Reported by `effect-tsgo diagnostics` at **warning** severity (the @effect/tsgo 0.74.1 default, kept by `tsconfig/base.json`).

**What it catches:** Warns when importing @effect/match in projects targeting Effect v4, where Match is included directly in the effect package.

**Fix:** Import Match from effect instead of @effect/match.

**Baselinable:** Yes: `check --save-baseline --rule effect:obsoleteMatchImport --adr docs/adr/<name>.md`, with an ADR saying why.

**Why:** [effect-stack](../../adr/effect-stack.md).
