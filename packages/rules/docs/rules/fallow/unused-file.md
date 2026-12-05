---
id: fallow:unused-file
fix: Delete this file if nothing loads it; otherwise declare it as an entry point (package.json main/bin/exports, or entries in standard.json)
adr: context-map
since: 0.1.0
url: https://fallow.tools/docs/rules/unused-file/
---

# fallow:unused-file

File is not reachable from any entry point. Reported by fallow, which `check` runs with `fallow/base.json` and the
config it generates from standard.json.

**Entry points:** fallow starts from your `package.json`'s `main`, `bin` and `exports`, plus every test file
(`*.test.*` or `*.spec.*`), every
module whose path is a single file (such as `src/main.ts`), and each module's `entries` in `standard.json`. A
project with none of `main`, `bin` or `exports` has no entry point but its tests, so all of its live code is
reported here.

**Fix:** delete the file if nothing loads it. If something does (your app's start file, a script node runs, a plugin
a tool loads by path), declare it as an entry point: in `package.json`'s `main`, `bin` or `exports`, or in its
module's `entries` in `standard.json`, one existing file per line (no globs). Adding an entry widens the map, so it
gets the review a new `mayUse` edge gets.

**Baselinable:** yes, as `check --save-baseline --rule fallow:unused-file --adr docs/adr/<name>.md`, with an ADR saying why.

**Why:** [context-map](../../adr/context-map.md).

**Upstream:** fallow's page for the rule, https://fallow.tools/docs/rules/unused-file/
