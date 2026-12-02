---
id: standard:module-cycle
fix: Merge the modules, or move what they share into a third module both may use; use an event only to break a cycle.
adr: context-map
since: 0.1.0
---

# standard:module-cycle

Reported on `standard.json`, once per group of modules that may use each other.

**What it catches:** a cycle in the `mayUse` graph: `billing` may use `platform` and `platform` may use `billing`,
directly or through other modules. Architecture decision 1 allows no module cycles. fallow's own
`circular-dependency` only sees cycles between files, so two modules can depend on each other through different
files without it noticing; this rule reads the map itself.

**Example:** `standard.json lets modules depend on each other in a cycle: billing → platform → billing. Modules may not form cycles.`

**Fix:** merge the modules, or move what they share into a third module that both may use, and remove the edge that
closes the cycle from `standard.json`. Use an event only to break a cycle.

**Baselinable:** No: `standard:*` rules are never baselined.

**Why:** [context-map](../../adr/context-map.md).
