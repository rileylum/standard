---
id: standard:baseline-growth
fix: Fix the new findings instead of baselining them, then save the baseline again so the count goes back down. Only the change that upgrades the standard past a rule's since may add that rule's counts.
adr: baselines
since: 0.1.0
---

# standard:baseline-growth

Reported by `check --fail-on-baseline-growth` (on by default when `CI` is set), on `.standard/baseline.json`.

**What it catches:** a baseline that lets more findings through than the base ref's baseline did. One finding per
(rule, file) whose count rose, naming the rule, the file and both counts. A count rises when:

- a file's count for a rule is higher than at the base ref, or the file has a count it didn't have; or
- a rule appears in the baseline that the base ref's baseline didn't have.

Neither is growth for a rule whose `since` is newer than the standard version installed at the base ref: that change
is the upgrade that brings the rule in, and its existing violations are what the baseline is for. A base ref with no
baseline file counts as an empty baseline. The installed version is read from the base ref's `package.json` and its
pnpm overrides, as pnpm applies them: an override keyed `@standard/rules@<range>` counts only when the declared spec
is an exact version inside that range, never beside a git spec.

**Fix:** fix the findings the baseline was hiding, then run `check --save-baseline` so the counts drop. Don't
save a higher count to get past a failing build: that is the erosion this rule exists to stop. If a rule is wrong
for this code, change the rule in the standard, with an ADR.

**Baselinable:** No: `standard:*` rules are never baselined.

**Why:** [baselines](../../adr/baselines.md).
