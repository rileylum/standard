---
id: standard:unused-dependency
fix: Remove the module from the importer's mayUse in standard.json.
adr: context-map
since: 0.1.0
---

# standard:unused-dependency

`standard.json` allows an edge that no import uses: a module lists another in its `mayUse`, but nothing in it
imports from that module.

**What it catches:** an allowed edge left behind after the last import across it was deleted. An unused edge is a
standing permission nobody needs; left in place, it lets the next change add the dependency back without the design
deciding it.

**Example:** `billing may use ledger but imports nothing from it.` The finding points at the `"ledger"` entry in
billing's `mayUse` in `standard.json`.

**Fix:** remove `ledger` from `billing.mayUse` in `standard.json`. Removing an edge only narrows the map, so any slice
may do it. If the edge is about to be used by planned work, that work adds the import in the same change.

**How it's counted:** over the whole project's imports, even under `--affected`, since an unchanged file can keep an
edge in use. Imports from a module's tests and `testing/` folder don't count as uses.

**Baselinable:** No. The map must match the code.

**Why:** [context-map](../../adr/context-map.md).
