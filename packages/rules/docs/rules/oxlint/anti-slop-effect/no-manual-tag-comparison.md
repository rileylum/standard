---
id: oxlint:anti-slop-effect/no-manual-tag-comparison
fix: Use Match (Match.tag) or the type's own is-guard instead of comparing _tag by hand.
adr: effect-v4-only
since: 0.1.0
---

# oxlint:anti-slop-effect/no-manual-tag-comparison

Vendored from anti-slop's Effect plugin.

**What it catches:** `x._tag === "Literal"` and its variants.

**Fix:** Use Match (Match.tag) or the type's own is-guard instead of comparing _tag by hand.

**Baselinable:** yes (`check --save-baseline --rule oxlint:anti-slop-effect/no-manual-tag-comparison --adr docs/adr/<name>.md`), with an ADR saying why.

**Why:** [effect-v4-only](../../../adr/effect-v4-only.md).
