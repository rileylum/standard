---
id: standard:missing-module
fix: Remove the module from standard.json, or restore its folder.
adr: context-map
since: 0.1.0
---

# standard:missing-module

A module is declared in `standard.json` but nothing exists at its path.

**What it catches:** a folder that was deleted or renamed while the map kept the old entry. Without this, the map
would keep allowing edges to a module that no longer exists.

**Example:** `billing is declared but src/billing/ does not exist.`

**Fix:** remove the module from `standard.json` (and from every `mayUse` that names it), or restore the folder.
Removing a module only narrows the map, so any change may do it.

**Baselinable:** No. The map must match the tree.

**Why:** [context-map](../../adr/context-map.md).
