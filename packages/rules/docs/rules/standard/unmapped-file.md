---
id: standard:unmapped-file
fix: Move it into an existing module, or declare a new module for it in standard.json, which is a reviewed change to the map.
adr: context-map
since: 0.1.0
---

# standard:unmapped-file

A source file that fallow analyses sits in no module of `standard.json`.

**What it catches:** code added outside the context map. Every file fallow sees must belong to a module, so a new
folder can't quietly escape the boundary rules (fallow's `boundaries.coverage.requireAllFiles`).

**Example:** `src/reports/ is in no module.`

**Fix:** move the file into an existing module. If it really is a new module, that is a widening of the map: declare
it in `standard.json` (its `path` and `mayUse`), give it an `index.ts`, and have the change reviewed like any other
change to the map.

**Baselinable:** No.

**Why:** [context-map](../../adr/context-map.md).
