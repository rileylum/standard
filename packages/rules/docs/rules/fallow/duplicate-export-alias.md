---
id: fallow:duplicate-export-alias
fix: Keep one name for the binding and remove the other export names, after moving their importers to the kept name.
adr: context-map
since: 0.1.0
url: https://fallow.tools/docs/rules/duplicate-export-alias/
---

# fallow:duplicate-export-alias

One module exports one binding under two or more names, as in `export { price, price as oldPrice }`. Two names for
one thing make a module's public surface look bigger than it is, and importers drift between them.

**Fix:** pick one name, move every importer of the other names to it, then remove the other names from the export
list. An old name kept for callers that haven't moved is a baseline entry with an ADR, not a second export. The
finding is a warning, so `check` still passes with it.

**Baselinable:** yes, as `check --save-baseline --rule fallow:duplicate-export-alias --adr docs/adr/<name>.md`, with an ADR saying why.

**Why:** [context-map](../../adr/context-map.md).

**Upstream:** fallow's page for the rule, https://fallow.tools/docs/rules/duplicate-export-alias/
