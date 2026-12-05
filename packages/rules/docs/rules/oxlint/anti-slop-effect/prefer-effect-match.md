---
id: oxlint:anti-slop-effect/prefer-effect-match
fix: Use Match.value(x).pipe(Match.when(...), ...) or a lookup table instead of a chained ternary over the same value.
adr: effect-v4-only
since: 0.1.0
---

# oxlint:anti-slop-effect/prefer-effect-match

Vendored from anti-slop's Effect plugin.

**What it catches:** a chained ternary comparing one value with literals.

**Fix:** Use Match.value(x).pipe(Match.when(...), ...) or a lookup table instead of a chained ternary over the same value.

**Baselinable:** yes (`check --save-baseline --rule oxlint:anti-slop-effect/prefer-effect-match --adr docs/adr/<name>.md`), with an ADR saying why.

**Why:** [effect-v4-only](../../../adr/effect-v4-only.md).
