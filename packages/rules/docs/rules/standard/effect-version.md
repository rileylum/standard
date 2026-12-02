---
id: standard:effect-version
fix: Declare effect at an exact 4.x version (e.g. "4.1.7"), and move any Effect 3 code to the v4 APIs.
adr: dependencies
since: 0.1.0
---

# standard:effect-version

Reported on a `package.json`, at effect's line.

**What it catches:** `effect` declared, in any `package.json` git sees under the root, at anything other than an
exact 4.x version: `3.22.6`, `^4.1.7`, `latest`, a git URL.

A range is also `standard:unpinned-dependency`; both are reported, since they ask for different things.

**Fix:** declare `effect` at an exact 4.x version. Effect 3 code needs the v4 renames (`Context.Tag` →
`Context.Service`, `Either` → `Result`, `catchAll` → `catch`, …); tsc reports every v3 name that v4 no longer
exports.

**Baselinable:** No: `standard:*` rules are never baselined.

**Why:** [dependencies](../../adr/dependencies.md), and [effect-stack](../../adr/effect-stack.md) for Effect v4.
