---
id: oxlint:anti-slop-effect/no-manual-effect-error-tag
fix: Use Effect.catchTag or Effect.catchTags instead of matching error._tag inside a broad Effect.catch handler.
adr: effect-v4-only
since: 0.1.0
---

# oxlint:anti-slop-effect/no-manual-effect-error-tag

Vendored from anti-slop's Effect plugin, which this package registers.

**What it catches:** a comparison or `switch` on `_tag` inside `Effect.catch`.

**Fix:** Use Effect.catchTag or Effect.catchTags instead of matching error._tag inside a broad Effect.catch handler.

**Baselinable:** yes (`check --save-baseline --rule oxlint:anti-slop-effect/no-manual-effect-error-tag --adr docs/adr/<name>.md`), with an ADR saying why.

**Why:** [effect-v4-only](../../../adr/effect-v4-only.md).
