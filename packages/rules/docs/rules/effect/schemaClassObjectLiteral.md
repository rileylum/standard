---
id: effect:schemaClassObjectLiteral
fix: Build the instance with the class (new or make) instead of an object literal.
adr: effect-stack
since: 0.1.0
---

# effect:schemaClassObjectLiteral

Reported by `effect-tsgo diagnostics` at **warning** severity (the @effect/tsgo 0.74.1 default, kept by `tsconfig/base.json`).

**What it catches:** Warns when object literals are checked as Schema class instances without the class prototype.

**Fix:** Build the instance with the class (new or make) instead of an object literal.

**Baselinable:** Yes: `check --save-baseline --rule effect:schemaClassObjectLiteral --adr docs/adr/<name>.md`, with an ADR saying why.

**Why:** [effect-stack](../../adr/effect-stack.md).
