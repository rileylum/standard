---
id: oxlint:anti-slop/require-safety-comment-for-type-assertion
fix: Remove the assertion if you can; otherwise put a SAFETY: comment right before it, stating the invariant that makes it true.
adr: cloudflare-config
since: 0.1.0
---

# oxlint:anti-slop/require-safety-comment-for-type-assertion

Vendored from anti-slop.

**What it catches:** a type assertion (`as`, other than `as const`) without a `SAFETY:` comment right before it.

**Fix:** Remove the assertion if you can; otherwise put a SAFETY: comment right before it, stating the invariant that makes it true.

**Baselinable:** yes (`check --save-baseline --rule oxlint:anti-slop/require-safety-comment-for-type-assertion --adr docs/adr/<name>.md`), with an ADR saying why.

**Why:** [cloudflare-config](../../../adr/cloudflare-config.md).
