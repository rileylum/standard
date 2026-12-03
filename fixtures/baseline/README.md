# fixtures/baseline

An overlay on `fixtures/clean` (see `copyFixture`): clean plus legacy code whose findings are baselined.

- `src/billing/legacy.ts` has two `effect:globalErrorInEffectFailure` warnings (lines 5 and 8, column 53),
  both baselinable.
- `.standard/baseline.json` allows exactly those two, so a full `check` on this fixture finds nothing to report.
- Adding a third `Effect.fail(new Error(...))` to `legacy.ts` raises the count above the baseline: all three are
  reported. Saving the baseline after that and comparing with the committed one gives one
  `standard:baseline-growth`.
