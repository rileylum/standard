---
id: effect:obsoleteSchemaImport
fix: Import Schema from effect instead of @effect/schema.
adr: effect-stack
since: 0.1.0
---

# effect:obsoleteSchemaImport

Reported by `effect-tsgo diagnostics` at **warning** severity (the @effect/tsgo 0.74.1 default, kept by `tsconfig/base.json`).

**What it catches:** Warns when importing @effect/schema in projects targeting Effect v4, where Schema is included directly in the effect package.

**Fix:** Import Schema from effect instead of @effect/schema.

**Baselinable:** Yes: `check --save-baseline --rule effect:obsoleteSchemaImport --adr docs/adr/<name>.md`, with an ADR saying why.

**Why:** [effect-stack](../../adr/effect-stack.md).
