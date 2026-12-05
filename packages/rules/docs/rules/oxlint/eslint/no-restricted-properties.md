---
id: oxlint:eslint/no-restricted-properties
fix: Read it through a platform/ service and inject it: process.env through the Config service (platform/config), Date.now through the Clock.
adr: platform-boundary
since: 0.1.0
---

# oxlint:eslint/no-restricted-properties

oxlint's built-in `no-restricted-properties`, configured by the preset for `process.env` and `Date.now`, and off under `**/platform/**`.

**What it catches:** `process.env` or `Date.now` read outside a `platform/` folder. Keeping `process.env` inside platform/ keeps configuration read in one place.

**Fix:** Read it through a platform/ service and inject it: process.env through the Config service (platform/config), Date.now through the Clock.

**Baselinable:** yes (`check --save-baseline --rule oxlint:eslint/no-restricted-properties --adr docs/adr/<name>.md`), with an ADR saying why.

**Why:** [platform-boundary](../../../adr/platform-boundary.md).
