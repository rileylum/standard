---
id: standard:inline-suppression
fix: Remove the comment and fix the finding it hides. If the rule is baselinable, baseline it instead with the ADR that says why (check --save-baseline --rule <id> --adr docs/adr/<name>.md); if the rule is wrong for this code, change the rule in the standard.
adr: no-suppressions
since: 0.1.0
---

# standard:inline-suppression

Reported at the comment's line and column, once per comment.

**What it catches:** a comment, in any `.ts .tsx .mts .cts .js .jsx .mjs .cjs` file git sees under the root
(tracked, or untracked and not ignored), that holds one of these markers, with any suffix such as `-line`,
`-next-line` or `-file`:

| Engine | Markers |
| --- | --- |
| oxlint | `oxlint-disable`, `eslint-disable` |
| fallow | `fallow-ignore`, `@expected-unused` |
| TypeScript | `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck` |
| Effect diagnostics | `@effect-diagnostics` |

The same words inside a string, a template literal or a regex are not comments and are not reported. The whole tree
is scanned, also under `check --affected`: the scan is cheap, and a suppression anywhere hides a finding.

**Fix:** delete the comment and fix what it was hiding. If the hidden finding's rule can be baselined (oxlint,
fallow, Effect warnings), write an ADR with the reason and run
`check --save-baseline --rule <id> --adr docs/adr/<name>.md` instead. Type
errors, Effect errors and `standard:*` findings can't be baselined: fix them. If the rule itself is wrong for this
code, the change belongs in the standard, with an ADR.

**Baselinable:** No: `standard:*` rules are never baselined.

**Why:** [no-suppressions](../../adr/no-suppressions.md).
