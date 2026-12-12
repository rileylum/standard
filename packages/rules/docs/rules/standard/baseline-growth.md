---
id: standard:baseline-growth
fix: Fix the new findings instead of baselining them, then save the baseline again so the count goes back down. Only the change that upgrades the standard past a rule's since may add that rule's counts.
adr: baselines
since: 0.1.0
---

# standard:baseline-growth

Reported by `check --fail-on-baseline-growth` (on by default when `CI` is set), on `.standard/baseline.json`. It is an
error. A warning comes with it, or on its own, when the base ref's `pnpm-workspace.yaml` can't be read.

**What it catches:** a baseline that lets more findings through than the base ref's baseline did. One finding per
(rule, file) whose count rose, naming the rule, the file and both counts. A count rises when:

- a file's count for a rule is higher than at the base ref, or the file has a count it didn't have; or
- a rule appears in the baseline that the base ref's baseline didn't have.

Neither is growth for a rule whose `since` is newer than the standard version installed at the base ref: that change
is the upgrade that brings the rule in, and its existing violations are what the baseline is for. A base ref with no
baseline file counts as an empty baseline. The installed version is read from the base ref's `package.json` and its
pnpm overrides, as pnpm applies them: an override keyed `@standard/rules@<range>` counts only when the declared spec
is an exact version inside that range, never beside a git spec.

**When the base's version isn't known:** if the base ref's `pnpm-workspace.yaml` can't be read (for a reason listed in
[`standard:unreadable-workspace`](unreadable-workspace.md)), an override in it may set a version `check` can't see.
`check` then goes by the version installed now, so no rule counts as new and every count that rose is an error. One
warning says so: `baseline growth checked with no rule counted as new: the base's pnpm-workspace.yaml can't be read`.
Its fix gives the line in the base's file and the reason. If this change upgrades the standard and the counts of a rule
the upgrade adds are reported, repair the base's `pnpm-workspace.yaml` in its own PR first, then bring this change up to
date with it. When only the file's `packages:` can't be read, its overrides still are: growth is checked as usual, with
no warning.

**Fix:** fix the findings the baseline was hiding, then run `check --save-baseline` so the counts drop. Don't
save a higher count to get past a failing build: that is the erosion this rule exists to stop. If a rule is wrong
for this code, change the rule in the standard, with an ADR.

**Baselinable:** No: `standard:*` rules are never baselined.

**Why:** [baselines](../../adr/baselines.md).
