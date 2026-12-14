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

**A rule that isn't in this version of the standard:** `--save-baseline --rule` refuses its id, so the fix is another
one. `check` can't tell a rule that a newer standard added from one that was removed, so the message covers both:

- If a newer standard saved the baseline, run `pnpm install`, which brings in the version that has the rule.
- Otherwise the rule was removed, as 0.6.0 removed `fallow:high-cyclomatic-complexity`. Delete its entries from
  `.standard/baseline.json` by hand: the one under `counts`, and the one under `adrs` if it has one. Delete its ADR file
  too, if nothing else cites it. No finding has that rule, so nothing else changes.

The warning comes only when the rule's ADR isn't recorded or is gone. With the ADR in place, the note that a full
`check` prints after its summary says the same.

**Baselinable:** No: `standard:*` rules are never baselined.

**Why:** [baselines](../../adr/baselines.md).
