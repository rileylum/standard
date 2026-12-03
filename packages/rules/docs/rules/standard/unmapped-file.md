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

**Root tool configs are exempt:** a file at the project root named `*.config.ts`, `.mts`, `.cts`, `.js`, `.mjs` or
`.cjs` (`vitest.config.ts`, `vite.config.ts`, `eslint.config.mjs` and so on) belongs to no module and isn't
reported. In a pnpm workspace the same holds at the root of each workspace package: a folder with a `package.json`
that a `packages:` glob of the root `pnpm-workspace.yaml` matches, so `apps/ui/vite.config.ts` is exempt too. A config
file in a subfolder, such as `tools/vite.config.ts` or `apps/ui/tools/vite.config.ts`, still has to be in a module.

**Example:** `src/reports/ is in no module.`

**Fix:** move the file into an existing module, or, if it is a tool config, to the project root or a workspace
package's root. If it really is a new module, that is a widening of the map: declare
it in `standard.json` (its `path` and `mayUse`), give it an `index.ts`, and have the change reviewed like any other
change to the map.

**Baselinable:** No.

**Why:** [context-map](../../adr/context-map.md).
