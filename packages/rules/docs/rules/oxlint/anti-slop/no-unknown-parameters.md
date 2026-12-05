---
id: oxlint:anti-slop/no-unknown-parameters
fix: Accept a named domain type, and decode unknown input with Schema at the I/O boundary before calling this function.
adr: cloudflare-config
since: 0.1.0
---

# oxlint:anti-slop/no-unknown-parameters

Vendored from anti-slop.

**What it catches:** a parameter typed `unknown`, except `cause` and type-predicate subjects.

**Fix:** Accept a named domain type, and decode unknown input with Schema at the I/O boundary before calling this function.

**Baselinable:** yes (`check --save-baseline --rule oxlint:anti-slop/no-unknown-parameters --adr docs/adr/<name>.md`), with an ADR saying why.

**Why:** [cloudflare-config](../../../adr/cloudflare-config.md).
