---
id: standard:unmapped-file
fix: Move it into an existing module; a new module needs a map slice in the design.
adr: context-map
since: 0.1.0
---

# standard:unmapped-file

A source file that fallow analyses sits in no module of `standard.json`.

**What it catches:** code added outside the context map. Every file fallow sees must belong to a module, so a new
folder can't quietly escape the boundary rules (fallow's `boundaries.coverage.requireAllFiles`).

**Example:** `src/reports/ is in no module.`

**Fix:** move the file into an existing module. If it really is a new module, that is a widening of the map: the
design adds it in a map slice, which owns `standard.json` and the new module's `index.ts`. An implementer who meets
this finding without such a slice stops and reports it.

**Baselinable:** No.

**Why:** [context-map](../../adr/context-map.md).
