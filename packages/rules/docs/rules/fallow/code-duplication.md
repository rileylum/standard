---
id: fallow:code-duplication
fix: Extract the duplicated block into one function in the module that owns it, and call it from both places.
adr: context-map
since: 0.1.0
url: https://fallow.tools/docs/rules/code-duplication/
---

# fallow:code-duplication

A block of code (at least 5 lines and 50 tokens, fallow's defaults in `mild` mode) appears more than once. Each copy
is one finding, and its message names the other copies.

**Fix:** extract the block into one function and call it from each place. When the copies sit in different modules,
put the function in a module both may use; if there is none, choosing where it lives is a change to `standard.json`,
reviewed as such.

**Baselinable:** yes, as `check --save-baseline --rule fallow:code-duplication --adr docs/adr/<name>.md`, with an ADR saying why.

**Why:** [context-map](../../adr/context-map.md).

**Upstream:** fallow's page for the rule, https://fallow.tools/docs/rules/code-duplication/
