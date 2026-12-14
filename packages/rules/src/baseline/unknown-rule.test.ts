import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { BASELINE_FILE, decode, slack, unexplained } from "./index.ts"

/** A rule check had until 0.6.0: the catalog has no entry for it, so --save-baseline --rule refuses its id. */
const REMOVED = "fallow:high-cyclomatic-complexity"
/** A rule only a newer standard has. The catalog has no entry for it either, so check can't tell the two apart. */
const NEWER = "oxlint:eslint/no-later-rule"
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
  it.effect("that isn't in this version of the standard: the warning says so and what to do, with no command check would refuse", () =>
    Effect.gen(function*() {
      for (const rule of [REMOVED, NEWER]) {
        const found = yield* warningsFor({ counts: { [rule]: { [SCORE]: 2 } } })
        expect(found).toEqual([warning(
          `${rule} has 2 baselined findings, but the rule isn't in this version of the standard.`,
          `${rule} isn't in this version of the standard. If a newer standard saved the baseline, run pnpm install; ` +
            "otherwise delete the rule's counts and adrs entries from .standard/baseline.json, and its ADR file if nothing " +
            "else cites it."
        )])
        expect(JSON.stringify(found)).not.toContain("--save-baseline")
      }
    }))

  it.effect("that isn't in this version of the standard, its ADR recorded but gone: the same warning", () =>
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
  it.effect("that isn't in this version of the standard: its pair says so, and the pair of a rule check has is the one it always was", () =>
    Effect.gen(function*() {
      const counts = { [REMOVED]: { [SCORE]: 2 }, [COMPLEXITY]: { [SCORE]: 1 } }
      const baseline = yield* decode(BASELINE_FILE, JSON.stringify({ version: 1, counts }))
      expect(slack([], baseline, isKnown)).toStrictEqual([
        { rule: REMOVED, file: SCORE, allowed: 2, found: 0, unknownRule: true },
        { rule: COMPLEXITY, file: SCORE, allowed: 1, found: 0 }
      ])
    }))
})
