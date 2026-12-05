---
id: fallow:high-cognitive-complexity
fix: Split the function into smaller functions, each doing one thing, and flatten nesting with early returns.
adr: context-map
since: 0.1.0
url: https://fallow.tools/docs/rules/high-cognitive-complexity/
---

# fallow:high-cognitive-complexity

A function's cognitive complexity is above 15 (`health.maxCognitive` in `fallow/base.json`). Cognitive complexity
grows with nesting and with breaks in linear flow, so it measures how hard the function is to read, where oxlint's
`complexity` counts paths.

**Fix:** extract the nested branches into named functions, and replace nesting with early returns. Don't raise the
threshold for one function.

**Baselinable:** yes, as `check --save-baseline --rule fallow:high-cognitive-complexity --adr docs/adr/<name>.md`, with an ADR saying why.

**Why:** [context-map](../../adr/context-map.md).

**Upstream:** fallow's page for the rule, https://fallow.tools/docs/rules/high-cognitive-complexity/
