---
id: oxlint:anti-slop-effect/no-manual-tagged-construction
fix: Construct the value with its constructor (a Schema tagged make, a tagged class or error, or a Data.taggedEnum variant) instead of writing _tag.
adr: effect-v4-only
since: 0.1.0
---

# oxlint:anti-slop-effect/no-manual-tagged-construction

Vendored from anti-slop's Effect plugin.

**What it catches:** an object literal with a literal `_tag`, outside `Match.when` patterns.

**Fix:** Construct the value with its constructor (a Schema tagged make, a tagged class or error, or a Data.taggedEnum variant) instead of writing _tag.

**Baselinable:** yes (`check --save-baseline --rule oxlint:anti-slop-effect/no-manual-tagged-construction --adr docs/adr/<name>.md`), with an ADR saying why.

**Why:** [effect-v4-only](../../../adr/effect-v4-only.md).
