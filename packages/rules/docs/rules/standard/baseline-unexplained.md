---
id: standard:baseline-unexplained
fix: Write the ADR that says why the rule's findings are tolerated, then re-save the rule with it - check --save-baseline --rule <id> --adr docs/adr/<name>.md. Or fix the findings and save the baseline again, so the rule leaves it.
adr: baselines
since: 0.3.0
---

# standard:baseline-unexplained

Reported by every `check` that applies a baseline, as a warning on `.standard/baseline.json`, once per rule.

**What it catches:** a rule with counts in the baseline and no ADR to explain them. The baseline's `adrs` field maps
each rule id to the ADR (a path relative to the project root) that says why that rule's findings are tolerated:

```json
{
  "version": 1,
  "counts": { "oxlint:eslint/max-lines": { "src/legacy/big.ts": 1 } },
  "adrs": { "oxlint:eslint/max-lines": "docs/adr/legacy-big-files.md" }
}
```

A rule is reported when it has no entry in `adrs`, or when its entry names a file that isn't in the project. The
message names the rule and how many findings the baseline holds for it. It's a warning, so it doesn't fail `check`:
a baseline written before 0.3.0 keeps working, and says which rules still need their reason written down.

**Fix:** write the ADR, then record it with `check --save-baseline --rule <id> --adr docs/adr/<name>.md`. The ADR has
to exist inside the project root; any name or extension will do. One ADR explains a rule; the counts say where. A
`check --save-baseline` without `--rule` keeps the ADRs already recorded for the rules that remain. If the findings
can be fixed instead, fix them and run `check --save-baseline`, and the rule leaves the baseline with its ADR.

**A rule check no longer has:** when the baseline counts a rule the standard has since removed (0.6.0 removed
`fallow:high-cyclomatic-complexity`, say), `--save-baseline --rule` refuses its id. The fix is to delete every entry
for it from `.standard/baseline.json` by hand: the one under `counts`, and the one under `adrs` if it has one. No
finding has that rule, so nothing else changes. This warning says so only when the rule's ADR isn't recorded or is gone.
With the ADR in place there is no warning, and the note a full `check` prints after its summary says it instead. If a
newer standard than the one installed saved the baseline, the rule isn't gone: run `pnpm install` instead.

**Baselinable:** No: `standard:*` rules are never baselined.

**Why:** [baselines](../../adr/baselines.md).
