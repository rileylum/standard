---
id: oxlint:anti-slop/no-runtime-typeof
fix: Decode the value with Schema at its boundary and work with the decoded type, instead of probing it with typeof.
adr: cloudflare-config
since: 0.1.0
---

# oxlint:anti-slop/no-runtime-typeof

Vendored from anti-slop.

**What it catches:** `typeof` checks that narrow a value's representation, outside type guards and existence probes.

**Fix:** Decode the value with Schema at its boundary and work with the decoded type, instead of probing it with typeof.

**Baselinable:** yes (`check --save-baseline --rule oxlint:anti-slop/no-runtime-typeof --adr docs/adr/<name>.md`), with an ADR saying why.

**Why:** [cloudflare-config](../../../adr/cloudflare-config.md).
