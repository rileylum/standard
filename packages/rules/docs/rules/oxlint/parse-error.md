---
id: oxlint:parse-error
fix: Fix the syntax error; tsc reports the same file as ts:type-error, usually with a clearer message.
adr: cloudflare-config
since: 0.1.0
---

# oxlint:parse-error

oxlint couldn't parse the file, so it linted nothing in it. Its JSON gives parse errors no rule code; check reports
them under this id. oxlint's other report without a code, an unused disable comment, isn't one of these: check drops
it, because `standard:inline-suppression` already reports every such comment.

**Fix:** fix the syntax error; tsc reports the same file as `ts:type-error`, usually with a clearer message.

**Baselinable:** no in practice: the same file fails `ts:type-error`, which never is.

**Why:** [cloudflare-config](../../adr/cloudflare-config.md).
