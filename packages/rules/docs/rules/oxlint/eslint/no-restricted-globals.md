---
id: oxlint:eslint/no-restricted-globals
fix: Make HTTP calls through a platform/ service (an HTTP client layer) and inject it; only platform/ may call the global fetch.
adr: platform-boundary
since: 0.1.0
---

# oxlint:eslint/no-restricted-globals

oxlint's built-in `no-restricted-globals`, configured by the preset for `fetch`, and off under `**/platform/**`.

**What it catches:** the global `fetch` used outside a `platform/` folder.

**Fix:** Make HTTP calls through a platform/ service (an HTTP client layer) and inject it; only platform/ may call the global fetch.

**Baselinable:** yes (`check --save-baseline --rule oxlint:eslint/no-restricted-globals --adr docs/adr/<name>.md`), with an ADR saying why.

**Why:** [platform-boundary](../../../adr/platform-boundary.md).
