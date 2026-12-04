---
id: oxlint:standard/no-export-all
fix: Export each name explicitly (export { a, b } from "./x.ts"), so the module's surface reads in one place.
adr: cloudflare-config
since: 0.1.0
---

# oxlint:standard/no-export-all

The package's own JS plugin, `oxlint/plugins/standard/` (oxlint has no `no-restricted-syntax`).

**What it catches:** `export * from` and `export * as x from`.

**Fix:** Export each name explicitly (export { a, b } from "./x.ts"), so the module's surface reads in one place.

**Baselinable:** yes (`check --save-baseline --rule oxlint:standard/no-export-all --adr docs/adr/<name>.md`), with an ADR saying why.

**Why:** [cloudflare-config](../../../adr/cloudflare-config.md).
