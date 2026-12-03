---
id: standard:typescript-version
fix: Declare typescript in the root package.json's devDependencies at exactly the version @standard/rules pins (its own package.json's typescript).
adr: dependencies
since: 0.1.0
---

# standard:typescript-version

Reported on the root `package.json`: at typescript's line when it is declared at another version, without a line
when it is missing.

**What it catches:** a root `package.json` whose `dependencies` or `devDependencies` don't declare `typescript` at
exactly the version `@standard/rules` pins (7.0.2 in 0.1.0).

**Why the project declares it:** `effect-tsgo diagnostics` finds TypeScript in the project's own `node_modules`,
not in the standard's install, so the project has to provide it. Every other engine is the standard's own. Pinning it
to the standard's version keeps the Effect diagnostics on the TypeScript the fixtures were tested with; editors need
TypeScript in the project anyway.

**Fix:** set `"typescript": "<the standard's version>"` in the root `devDependencies`, and bump it whenever you
upgrade the standard to a release that bumps it (the changelog says so).

**Baselinable:** No: `standard:*` rules are never baselined.

**Why:** [dependencies](../../adr/dependencies.md).
