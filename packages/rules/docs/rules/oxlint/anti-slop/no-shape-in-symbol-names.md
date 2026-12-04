---
id: oxlint:anti-slop/no-shape-in-symbol-names
fix: Rename the symbol for its domain role (what it is for), not its structure.
adr: cloudflare-config
since: 0.1.0
---

# oxlint:anti-slop/no-shape-in-symbol-names

Vendored from anti-slop.

**What it catches:** "shape" (any case) in a symbol name.

**Fix:** Rename the symbol for its domain role (what it is for), not its structure.

**Baselinable:** yes (`check --save-baseline --rule oxlint:anti-slop/no-shape-in-symbol-names --adr docs/adr/<name>.md`), with an ADR saying why.

**Why:** [cloudflare-config](../../../adr/cloudflare-config.md).
