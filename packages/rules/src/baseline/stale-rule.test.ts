import { describe, expect, it } from "@effect/vitest"
import { Effect, Option } from "effect"
import type { Finding } from "../findings/index.ts"
import { apply, BASELINE_FILE, decode, growth, isNewSince, slack } from "./index.ts"
import type { Baseline } from "./index.ts"

/** A rule check no longer reports, so its counts match no finding, and the catalog has no entry for it. */
const REMOVED = "fallow:high-cyclomatic-complexity"
const COMPLEXITY = "oxlint:eslint/complexity"
const SCORE = "src/billing/score.ts"

/** The file a project saved while check still reported the rule, read as check reads it. */
const saved = decode(
  BASELINE_FILE,
  JSON.stringify({
    version: 1,
    counts: { [REMOVED]: { [SCORE]: 2 }, [COMPLEXITY]: { [SCORE]: 1 } },
    adrs: { [REMOVED]: "docs/adr/legacy-scoring.md", [COMPLEXITY]: "docs/adr/legacy-scoring.md" }
  })
)

const complexity = (line: number): Finding => ({
  engine: "oxlint",
  rule: "eslint/complexity",
  file: SCORE,
  line,
  severity: "error",
  message: "function has a complexity of 24. Maximum allowed is 12."
})

describe("a baseline that still counts a rule check no longer reports", () => {
  it.effect("apply reports nothing for it, and its count covers no other rule's finding in the file", () =>
    Effect.gen(function*() {
      const baseline = yield* saved
      expect(apply([], baseline)).toEqual([])
      expect(apply([complexity(2)], baseline)).toEqual([])
      expect(apply([complexity(2), complexity(30)], baseline)).toEqual([complexity(2), complexity(30)])
    }))

  it.effect("slack names its pair, with nothing found, and not the other rule's, whose count is used up", () =>
    Effect.gen(function*() {
      expect(slack([complexity(2)], yield* saved)).toEqual([{ rule: REMOVED, file: SCORE, allowed: 2, found: 0 }])
    }))

  it.effect("growth is none when the upgrade keeps or drops the count, and one finding when it rises: it is never new", () =>
    Effect.gen(function*() {
      const atBase = yield* saved
      const dropped: Baseline = { version: 1, counts: { [COMPLEXITY]: { [SCORE]: 1 } } }
      const raised: Baseline = { version: 1, counts: { ...dropped.counts, [REMOVED]: { [SCORE]: 3 } } }
      const isNew = isNewSince(new Map([[COMPLEXITY, { since: "0.1.0" }]]), Option.some("0.5.0"))
      expect(growth(atBase, atBase, isNew)).toEqual([])
      expect(growth(dropped, atBase, isNew)).toEqual([])
      expect(growth(raised, atBase, isNew).map((finding) => finding.message)).toEqual([
        `${BASELINE_FILE} allows 3 ${REMOVED} in ${SCORE}, up from 2 at the base ref.`
      ])
    }))
})
