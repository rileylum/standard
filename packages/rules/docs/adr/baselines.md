# ADR: one baseline over check's findings, counted per (rule, file), never allowed to grow

Status: accepted · Since: 0.1.0

## Context

Every new rule ships with a baseline: a release that adds or tightens a rule must not break a consumer's
build on violations that already exist. Of the engines `check` runs, only fallow has a baseline of its own; oxlint,
tsc and effect-tsgo have none. A baseline is also the easiest place to hide new problems, so it must only ever shrink,
except when the standard itself brings in a rule.

## Decision

- `check` keeps one baseline, `.standard/baseline.json`, over its normalised findings: `{ version: 1, counts, adrs? }`,
  where counts maps rule id → file → count. Engines' own baselines are not used.
- A run subtracts it per (rule, file). A pair at or below its count is dropped whole; a pair above it is reported
  whole, since a count can't tell which finding is new. Counting per file, not per line, survives edits that move
  lines.
- `check --save-baseline` writes the counts of the current findings; zero counts are dropped, so a fixed finding leaves
  the baseline. `--rule <id>` replaces only that rule's counts, and needs `--adr <path>`: the ADR that says why the
  rule is tolerated, a file inside the project. It is recorded in the baseline's `adrs` (rule id → path); since
  0.3.0, a baselined rule with no ADR, or one whose ADR is gone, gets a `standard:baseline-unexplained` warning. A save
  without `--rule` keeps the ADRs of the rules that remain. A save under `--affected` is refused: findings scoped
  to changed files would erase every other file's counts.
- Never baselined: TypeScript errors (`ts:*`), Effect diagnostics at error severity, and the standard's own rules
  (`standard:*`). They have to be fixed.
- `--fail-on-baseline-growth` compares the baseline with the one at the base ref and reports
  `standard:baseline-growth` for every (rule, file) count that rose, including a rule the base didn't have.
- The exception is a rule whose `since` is newer than the standard version installed at the base ref, read from the
  base's `package.json` (`#vX.Y.Z` in the `@standard/rules` spec). Only the change that upgrades the standard past a
  rule's `since` may add or raise that rule's counts. Making a rule stricter bumps its `since`. When the base's
  overrides of the standard disagree, the installed version stands in, so no rule counts as new, and a warning says so.

## Consequences

- A minor release can add a rule: the consumer upgrades, runs
  `check --save-baseline --rule <id> --adr docs/adr/<name>.md`, and commits both in
  one change. The changelog gives that command for every baselinable rule.
- In any other change, the baseline can only shrink. Moving a violation into a file that had none for that rule
  counts as growth.
- The base's version comes from the consumer's `@standard/rules` spec there: a `v<semver>` tag anywhere in a git
  spec's fragment, an exact version, or an `npm:` alias at one. The pin check reads specs with the same parser
  (`src/spec`), so a spec it accepts as a release is one the growth check can read. With `workspace:*`, the base's
  version is taken to be the installed one, so no rule counts as new and every growth fails. A commit or a local
  path is `standard:unpinned-dependency`.
