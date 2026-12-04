---
id: oxlint:standard/no-root-reexport
fix: Don't make the root file a barrel: import each module through its own index.ts, and keep the root file to the entry point's own code.
adr: cloudflare-config
since: 0.1.0
---

# oxlint:standard/no-root-reexport

The package's own JS plugin, `oxlint/plugins/standard/`. The rule decides what a root file is itself, because the preset's override globs resolve from the preset's folder.

**What it catches:** a re-export (`export { x } from`) in the project's root file, `index.ts` or `src/index.ts` relative to where check runs. A module's own `index.ts` may re-export its internals.

**Fix:** Don't make the root file a barrel: import each module through its own index.ts, and keep the root file to the entry point's own code.

**Baselinable:** yes (`check --save-baseline --rule oxlint:standard/no-root-reexport --adr docs/adr/<name>.md`), with an ADR saying why.

**Why:** [cloudflare-config](../../../adr/cloudflare-config.md).
