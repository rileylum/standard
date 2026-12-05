---
id: oxlint:eslint/no-restricted-imports
fix: Spawn processes only through platform/'s process service; for an Effect v3 package, import its v4 module from effect (effect/unstable/*) instead.
adr: platform-boundary
since: 0.1.0
---

# oxlint:eslint/no-restricted-imports

oxlint's built-in `no-restricted-imports`, configured by the preset; under `**/platform/**` only the Effect v3 bans stay.

**What it catches:** `node:child_process`, `child_process` or `node-pty` imported outside a `platform/` folder, and the Effect v3 packages (`@effect/platform`, `@effect/rpc`, `@effect/cluster`, `@effect/sql` and their subpaths) imported anywhere. The message names which. The Effect ban is [effect-v4-only](../../../adr/effect-v4-only.md).

**Fix:** Spawn processes only through platform/'s process service; for an Effect v3 package, import its v4 module from effect (effect/unstable/*) instead.

**Baselinable:** yes (`check --save-baseline --rule oxlint:eslint/no-restricted-imports --adr docs/adr/<name>.md`), with an ADR saying why.

**Why:** [platform-boundary](../../../adr/platform-boundary.md).
