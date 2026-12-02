---
id: fallow:unused-export
fix: Remove the export, or the whole declaration if nothing in its own file uses it either.
adr: context-map
since: 0.1.0
url: https://fallow.tools/docs/rules/unused-export/
---

# fallow:unused-export

An export that no file imports. Exports are a module's public surface; one nobody uses is dead API that still costs
reading and maintenance.

**Fix:** remove the `export` keyword, or the declaration if it's unused inside its file too. Don't keep it "for
later": add it back in the change that needs it.

**Baselinable:** yes, as `check --save-baseline --rule fallow:unused-export`.

**Why:** [context-map](../../adr/context-map.md).

**Upstream:** fallow's page for the rule, https://fallow.tools/docs/rules/unused-export/
