import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { BASELINE_FILE, decode, slack, unexplained } from "./index.ts"

/** A rule check had until 0.6.0: the catalog has no entry for it, so --save-baseline --rule refuses its id. */
const REMOVED = "fallow:high-cyclomatic-complexity"
const COMPLEXITY = "oxlint:eslint/complexity"
const SCORE = "src/billing/score.ts"
const ADR = "docs/adr/legacy-scoring.md"

const isKnown = (rule: string): boolean => rule === COMPLEXITY

/** The warnings for a project's baseline file, read as check reads it, when the project holds no ADR. */
const warningsFor = (file: { readonly counts: object; readonly adrs?: object }) =>
  decode(BASELINE_FILE, JSON.stringify({ version: 1, ...file })).pipe(
    Effect.map((baseline) => unexplained(baseline, () => false, isKnown))
  )

const warning = (message: string, fix: string) => ({
  engine: "standard",
  rule: "baseline-unexplained",
  file: BASELINE_FILE,
  severity: "warning",
  message,
  fix
})

describe("a baselined rule with no ADR", () => {
  it.effect("that check no longer has: the warning says so and what to delete, and gives no command check would refuse", () =>
    Effect.gen(function*() {
      const found = yield* warningsFor({ counts: { [REMOVED]: { [SCORE]: 2 } } })
      expect(found).toEqual([warning(
        "fallow:high-cyclomatic-complexity has 2 baselined findings, but the rule no longer exists.",
        "delete every fallow:high-cyclomatic-complexity entry from .standard/baseline.json: check no longer has that rule, " +
          "so they cover nothing"
      )])
      expect(JSON.stringify(found)).not.toContain("--save-baseline")
    }))

  it.effect("that check no longer has, its ADR recorded but gone: the same warning", () =>
    Effect.gen(function*() {
      const counts = { [REMOVED]: { [SCORE]: 2 } }
      expect(yield* warningsFor({ counts, adrs: { [REMOVED]: ADR } })).toEqual(yield* warningsFor({ counts }))
    }))

  it.effect("that check has: the warning is the one it always gave, a removed rule beside it or not", () =>
    Effect.gen(function*() {
      const fix = "re-save it with --save-baseline --rule oxlint:eslint/complexity --adr docs/adr/<name>.md"
      const known = { [COMPLEXITY]: { [SCORE]: 1 } }
      const without = warning("oxlint:eslint/complexity has 1 baselined finding but no ADR.", fix)
      expect(yield* warningsFor({ counts: known })).toEqual([without])
      expect((yield* warningsFor({ counts: { [REMOVED]: { [SCORE]: 2 }, ...known } })).slice(1)).toEqual([without])
      expect(yield* warningsFor({ counts: known, adrs: { [COMPLEXITY]: ADR } })).toEqual([warning(
        "oxlint:eslint/complexity has 1 baselined finding, but its ADR docs/adr/legacy-scoring.md doesn't exist.",
        fix
      )])
    }))
})

describe("a baselined rule with fewer findings than its count", () => {
  it.effect("that check no longer has: its pair says so, and the pair of a rule check has is the one it always was", () =>
    Effect.gen(function*() {
      const counts = { [REMOVED]: { [SCORE]: 2 }, [COMPLEXITY]: { [SCORE]: 1 } }
      const baseline = yield* decode(BASELINE_FILE, JSON.stringify({ version: 1, counts }))
      expect(slack([], baseline, isKnown)).toStrictEqual([
        { rule: REMOVED, file: SCORE, allowed: 2, found: 0, ruleRemoved: true },
        { rule: COMPLEXITY, file: SCORE, allowed: 1, found: 0 }
      ])
    }))
})
