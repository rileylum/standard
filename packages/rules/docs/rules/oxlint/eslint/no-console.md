---
id: oxlint:eslint/no-console
fix: Log through a platform/ service and inject it where it's needed; only platform/ may touch console.
adr: platform-boundary
since: 0.1.0
---

# oxlint:eslint/no-console

oxlint's built-in `no-console`, on everywhere and off under `**/platform/**` by the preset's override (decisions 7, 20).

**What it catches:** `console` used outside a `platform/` folder.

**Fix:** Log through a platform/ service and inject it where it's needed; only platform/ may touch console.

**Baselinable:** yes (`check --save-baseline --rule oxlint:eslint/no-console --adr docs/adr/<name>.md`), with an ADR saying why.

**Why:** [platform-boundary](../../../adr/platform-boundary.md).
