---
id: ts:type-error
fix: Change the code until TypeScript accepts it; don't widen types to any, cast, or suppress the error.
adr: effect-stack
since: 0.1.0
---

# ts:type-error

Every TypeScript 7 compiler error, from `tsc -p tsconfig.json --noEmit`, with the TS error code at the start of the message.

**What it catches:** code that doesn't type-check under `tsconfig/base.json` (strict, exactOptionalPropertyTypes, noUncheckedIndexedAccess).

**Fix:** change the code until the compiler accepts it. Don't reach for `any`, `as` casts or suppression comments: those hide the error instead of fixing it.

**Baselinable:** No. Type errors are never baselined.

**Scope:** always the whole project, also under `check --affected`, because a changed export breaks files nobody edited.

**Why:** [effect-stack](../../adr/effect-stack.md).
