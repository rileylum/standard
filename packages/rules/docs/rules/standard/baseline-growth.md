---
id: standard:baseline-growth
fix: Fix the new findings instead of baselining them, then save the baseline again so the count goes back down. Only the change that upgrades the standard past a rule's since may add that rule's counts.
adr: baselines
since: 0.1.0
---

# standard:baseline-growth

Reported by `check --fail-on-baseline-growth` (on by default when `CI` is set), on `.standard/baseline.json`. It is an
error. A warning comes with it, or on its own, when `check` can't tell which version of the standard the base ref
installs.

**What it catches:** a baseline that lets more findings through than the base ref's baseline did. One finding per
(rule, file) whose count rose, naming the rule, the file and both counts. A count rises when:

- a file's count for a rule is higher than at the base ref, or the file has a count it didn't have; or
- a rule appears in the baseline that the base ref's baseline didn't have.

Neither is growth for a rule whose `since` is newer than the standard version installed at the base ref: that change
is the upgrade that brings the rule in, and its existing violations are what the baseline is for. A base ref with no
baseline file counts as an empty baseline.

**How the base's version is read:** from the base ref's `package.json` and its pnpm overrides, as pnpm 10.32.1 applies
them at the root:

- A `peerDependencies` range counts only when no other field declares the standard, as pnpm installs the other field's
  spec. The `declarations` reason below gives the one exception.
- If `package.json` has any override, in `pnpm.overrides` or `resolutions`, pnpm ignores every override in
  `pnpm-workspace.yaml`. A key in both `pnpm.overrides` and `resolutions` takes its `pnpm.overrides` value. Both were
  seen in real pnpm 10.32.1 installs.
- An override applies to the standard when its key is `@standard/rules`, or `@standard/rules@<selector>` and the selector
  matches the declared spec: it is the same text, or a range that holds the exact version declared. Beside a git spec,
  `workspace:*` or a tag such as `latest`, only the same text matches. A key with a parent
  (`<parent>>@standard/rules`) applies only when the parent is the root package, at a version in any range the key gives
  it. pnpm reads the root's version strictly: `v1.0.0` is 1.0.0, but `=1.0.0` or `1.0` is in no range.
- Overrides with the root package as parent come first: when one applies, pnpm doesn't read the ones without a parent.
- When every override that is left gives the same value, that is the version. When they give different values,
  pnpm 10.32.1 picks one by an order `check` doesn't guess.

**When the base's version isn't known:** `check` goes by the version installed now, so no rule counts as new and every
count that rose is an error. One warning says so: `baseline growth checked with no rule counted as new: …`, and its
fix says what to change. Make that change in its own PR, then bring this change up to date with it. If this
change upgrades the standard and the counts of a rule the upgrade adds are reported, that PR has to come first. The
warning ends in one of two ways.

`the base's pnpm-workspace.yaml can't be read`: the file can't be read, for a reason listed in
[`standard:unreadable-workspace`](unreadable-workspace.md), so an override in it may set a version `check` can't see. The
fix gives the line in the base's file and the reason: repair the file. When only its `packages:` can't be read, its
overrides still are: growth is checked as usual, with no warning.

`the base doesn't say which standard pnpm installs`: the fix names each override it is about, with its file, its line
when `check` finds it, its key and its value, or each field that declares the standard. There are five reasons:

| Reason | At the base | Fix |
| --- | --- | --- |
| several | Overrides of `@standard/rules` that all apply have different values. | Give them one value, or keep one. |
| selector | `check` can't tell whether an override applies: the declared spec is a range, a prerelease, or one `check` can't read (`^=0.4.0`, a version with a 16-digit part, or a tag with a digit such as `next-11`), `check` can't read a range in the key (one over 256 characters, say), or the key gives the root package a range and the root's version is a prerelease. | Drop the selector from the key, or declare the standard as a git tag. When it is the root package's range, drop that range from the key instead (`app@^1>@standard/rules` becomes `app>@standard/rules`): the fix then names the root's version. |
| reference | An override takes its spec from another package (`$<other>`) or a catalog (`catalog:`). | Write the version itself. |
| removed | The overrides that apply remove the standard from the root (`-`). Another package or install may still run it there. | If the standard should be installed at the root, drop the `-` override. If the removal is on purpose, the warning stays while the base removes the standard, and growth is still checked with no rule counted as new. While the base removes the standard, an upgrade that adds a rule's counts can't pass, so restore the standard at the base first. |
| declarations | `package.json` declares the standard in more than one field, with different specs. A `peerDependencies` range is one of them only when an override may turn it into a spec that isn't a range (a git tag, an `npm:` alias or a dist-tag, say), as pnpm can install that instead of the other field's: the fix then names the override too. | Declare it once. |

A base whose `package.json` doesn't declare the standard at all is a first adoption: every rule is new, with no warning.

**Fix:** fix the findings the baseline was hiding, then run `check --save-baseline` so the counts drop. Don't
save a higher count to get past a failing build: that is the erosion this rule exists to stop. If a rule is wrong
for this code, change the rule in the standard, with an ADR.

**Baselinable:** No: `standard:*` rules are never baselined.

**Why:** [baselines](../../adr/baselines.md).
