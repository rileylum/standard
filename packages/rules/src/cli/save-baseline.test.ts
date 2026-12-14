import { describe, expect, it } from "@effect/vitest"
import { Effect, Option, Ref } from "effect"
import { BASELINE_FILE, encode } from "../baseline/index.ts"
import type { Baseline } from "../baseline/index.ts"
import { exitCode as exitCodeOf, render } from "../findings/index.ts"
import { Files } from "../platform/index.ts"
import { describeFailure, describeSave, pipeline } from "./index.ts"
import { ADR, finding, options, platform, ROOT, withEngine } from "./testing/index.ts"

/** The baseline in the pipeline: applying it, saving it (whole or one rule, with its ADR), and its growth check. */

describe("pipeline: baseline", () => {
  it.effect("the baseline in the tree hides what it covers", () =>
    withEngine([finding("warning", "src/a.ts", 1), finding("error", "src/b.ts", 1)], (d) =>
      Effect.gen(function*() {
        const outcome = yield* pipeline(options(), d)
        expect(outcome.findings.map((f) => f.file)).toEqual(["src/b.ts"])
      })).pipe(
        Effect.provide(platform({
          files: {
            [`${ROOT}/${ADR}`]: "# why\n",
            [`${ROOT}/${BASELINE_FILE}`]: encode({
              version: 1,
              counts: { "fake:warning": { "src/a.ts": 1 } },
              adrs: { "fake:warning": ADR }
            })
          }
        }))
      ))

  it.effect("a baselined rule with no ADR, or a missing one, gives a catalogued standard:baseline-unexplained warning", () =>
    withEngine([finding("warning", "src/a.ts", 1), finding("error", "src/b.ts", 1)], (d) =>
      Effect.gen(function*() {
        const outcome = yield* pipeline(options(), d)
        expect(outcome.findings).toEqual([
          expect.objectContaining({
            engine: "standard",
            rule: "baseline-unexplained",
            file: BASELINE_FILE,
            severity: "warning",
            message: "fake:error has 1 baselined finding, but its ADR docs/adr/gone.md doesn't exist.",
            doc: "node_modules/@standard/rules/docs/rules/standard/baseline-unexplained.md"
          }),
          expect.objectContaining({
            rule: "baseline-unexplained",
            message: "fake:warning has 1 baselined finding but no ADR."
          })
        ])
        expect(exitCodeOf(outcome.findings)).toBe(0)
      })).pipe(
        Effect.provide(platform({
          files: {
            [`${ROOT}/${BASELINE_FILE}`]: encode({
              version: 1,
              counts: { "fake:warning": { "src/a.ts": 1 }, "fake:error": { "src/b.ts": 1 } },
              adrs: { "fake:error": "docs/adr/gone.md" }
            })
          }
        }))
      ))

  it.effect("a baselined rule whose ADR names a folder is unexplained, as --adr and Stop say", () =>
    withEngine([finding("warning", "src/a.ts", 1)], (d) =>
      Effect.gen(function*() {
        const outcome = yield* pipeline(options(), d)
        expect(outcome.findings).toEqual([
          expect.objectContaining({
            rule: "baseline-unexplained",
            message: "fake:warning has 1 baselined finding, but its ADR docs/adr doesn't exist."
          })
        ])
      })).pipe(
        Effect.provide(platform({
          files: {
            [`${ROOT}/${ADR}`]: "# why\n",
            [`${ROOT}/${BASELINE_FILE}`]: encode({
              version: 1,
              counts: { "fake:warning": { "src/a.ts": 1 } },
              adrs: { "fake:warning": "docs/adr" }
            })
          }
        }))
      ))

  it.effect("--save-baseline writes the baseline and applies it", () =>
    withEngine([finding("error", "src/a.ts", 1), finding("error", "src/a.ts", 2)], (d) =>
      Effect.gen(function*() {
        const outcome = yield* pipeline(options({ saveBaseline: true }), d)
        const expected: Baseline = { version: 1, counts: { "fake:error": { "src/a.ts": 2 } } }
        // Saved without --rule, so no ADR explains it: only the warning that says so is left.
        expect(outcome.findings.map((f) => `${f.rule} ${f.severity}`)).toEqual(["baseline-unexplained warning"])
        expect(outcome.saved).toEqual(Option.some(expected))
        expect(yield* (yield* Files).read(`${ROOT}/${BASELINE_FILE}`)).toBe(encode(expected))
      })).pipe(Effect.provide(platform())))
})

/** What every message about a baselined rule the catalog doesn't have says to do. */
const WHAT_TO_DO = "If a newer standard saved the baseline, run pnpm install; otherwise delete the rule's counts and adrs entries " +
  `from ${BASELINE_FILE}, and its ADR file if nothing else cites it.`

describe("pipeline: a baselined rule the catalog doesn't have", () => {
  it.effect("with no ADR, the warning says what to do: saving it again, as another rule's says to, is refused", () =>
    withEngine([], (d) =>
      Effect.gen(function*() {
        const { findings } = yield* pipeline(options(), d)
        expect(findings.map(({ fix, message }) => [message, fix])).toEqual([[
          "fake:unknown has 1 baselined finding, but the rule isn't in this version of the standard.",
          `fake:unknown isn't in this version of the standard. ${WHAT_TO_DO}`
        ]])
        const again = options({ saveBaseline: true, rule: Option.some("fake:unknown"), adr: Option.some(ADR) })
        expect((yield* Effect.flip(pipeline(again, d)))._tag).toBe("SaveRefused")
      })).pipe(
        Effect.provide(platform({
          files: {
            [`${ROOT}/${ADR}`]: "# why\n",
            [`${ROOT}/${BASELINE_FILE}`]: encode({ version: 1, counts: { "fake:unknown": { "src/a.ts": 1 } } })
          }
        }))
      ))

  it.effect("with its ADR in place, the slack note alone says what to do, with no check command; another rule's is as it was", () =>
    withEngine([], (d) =>
      Effect.gen(function*() {
        const { findings, slack } = yield* pipeline(options(), d)
        expect(render(findings, "human", { slack })).toBe(
          "0 errors, 0 warnings\n\n" +
            `baseline allows 1 fake:unknown in src/a.ts, but the rule isn't in this version of the standard. ${WHAT_TO_DO}\n` +
            "baseline allows 2 fake:warning in src/a.ts, found 0 — run check --save-baseline to tighten it\n"
        )
      })).pipe(
        Effect.provide(platform({
          files: {
            [`${ROOT}/${ADR}`]: "# why\n",
            [`${ROOT}/${BASELINE_FILE}`]: encode({
              version: 1,
              counts: { "fake:unknown": { "src/a.ts": 1 }, "fake:warning": { "src/a.ts": 2 } },
              adrs: { "fake:unknown": ADR, "fake:warning": ADR }
            })
          }
        }))
      ))
})

/** What --save-baseline --rule says when it refuses rule over a project with this baseline, having run and written nothing. */
const refusal = (rule: string, baseline: string) =>
  withEngine([], (d, calls) =>
    Effect.gen(function*() {
      const saving = options({ saveBaseline: true, rule: Option.some(rule), adr: Option.some(ADR) })
      const error = yield* Effect.flip(pipeline(saving, d))
      expect(error._tag).toBe("SaveRefused")
      expect(yield* Ref.get(calls)).toEqual([])
      expect(yield* (yield* Files).read(`${ROOT}/${BASELINE_FILE}`)).toBe(baseline)
      return describeFailure(error)
    })).pipe(
      Effect.provide(platform({ files: { [`${ROOT}/${ADR}`]: "# why\n", [`${ROOT}/${BASELINE_FILE}`]: baseline } }))
    )

/** A baseline file that counts one finding of rule. */
const counting = (rule: string): string => encode({ version: 1, counts: { [rule]: { "src/a.ts": 1 } } })

describe("pipeline: --save-baseline --rule with an id the catalog doesn't have", () => {
  const TYPO = "--rule oxlint:nosuch/rule: no rule has that id. Give the id as a finding prints it (e.g. oxlint:eslint/max-lines); " +
    "each rule's doc and the package's CHANGELOG.md list the ids."

  it.effect("the baseline counts it: the rule isn't in this version (0.6.0 removed fallow's cyclomatic limit), and what to do", () =>
    Effect.gen(function*() {
      const limit = "fallow:high-cyclomatic-complexity"
      expect(yield* refusal(limit, counting(limit))).toBe(
        "--rule fallow:high-cyclomatic-complexity: the rule isn't in this version of the standard (it was removed in 0.6.0), " +
          `so there is nothing to save. ${WHAT_TO_DO}`
      )
      expect(yield* refusal("fake:unknown", counting("fake:unknown"))).toBe(
        `--rule fake:unknown: the rule isn't in this version of the standard, so there is nothing to save. ${WHAT_TO_DO}`
      )
    }))

  it.effect("the baseline doesn't count it, or can't be read: no rule has that id, as it always said", () =>
    Effect.gen(function*() {
      for (const baseline of [counting("fake:unknown"), "not json"]) {
        expect(yield* refusal("oxlint:nosuch/rule", baseline)).toBe(TYPO)
      }
    }))
})

describe("pipeline: --save-baseline", () => {
  it.effect("--save-baseline that stops on the growth check's missing merge-base writes no baseline", () =>
    withEngine([finding("warning", "src/a.ts", 1)], (d) =>
      Effect.gen(function*() {
        const error = yield* Effect.flip(pipeline(options({ saveBaseline: true, failOnBaselineGrowth: true }), d))
        expect(error._tag).toBe("GrowthBaseMissing")
        expect(yield* (yield* Files).exists(`${ROOT}/${BASELINE_FILE}`)).toBe(false)
      })).pipe(Effect.provide(platform({ noMergeBase: true }))))

  it.effect("--save-baseline --rule: an id the catalog doesn't know is refused before any engine runs", () =>
    withEngine([], (d, calls) =>
      Effect.gen(function*() {
        const error = yield* Effect.flip(pipeline(options({ saveBaseline: true, rule: Option.some("oxlint:nosuch/rule") }), d))
        expect(error._tag).toBe("SaveRefused")
        expect(describeFailure(error)).toContain("no rule has that id")
        expect(yield* Ref.get(calls)).toEqual([])
        expect(yield* (yield* Files).exists(`${ROOT}/${BASELINE_FILE}`)).toBe(false)
      })).pipe(Effect.provide(platform())))

  it.effect("--save-baseline --rule: a rule that can't be baselined is refused (standard:*, an Effect error)", () =>
    withEngine([], (d) =>
      Effect.gen(function*() {
        for (const rule of ["standard:missing-module", "effect:floatingEffect"]) {
          const error = yield* Effect.flip(pipeline(options({ saveBaseline: true, rule: Option.some(rule) }), d))
          expect(describeFailure(error)).toContain("can't be baselined")
        }
        const saved = yield* pipeline(
          options({ saveBaseline: true, rule: Option.some("effect:unstableApiUsage"), adr: Option.some(ADR) }),
          d
        )
        expect(Option.isSome(saved.saved)).toBe(true)
      })).pipe(Effect.provide(platform({ files: { [`${ROOT}/${ADR}`]: "# why\n" } }))))

  it.effect("--save-baseline --rule: no --adr fails AdrRequired, an ADR that isn't there AdrMissing, both before any engine runs", () =>
    withEngine([finding("warning", "src/a.ts", 1)], (d, calls) =>
      Effect.gen(function*() {
        const rule = Option.some("fake:warning")
        const required = yield* Effect.flip(pipeline(options({ saveBaseline: true, rule }), d))
        expect(required._tag).toBe("AdrRequired")
        expect(describeFailure(required)).toContain("--adr docs/adr/<name>.md")
        const missing = yield* Effect.flip(pipeline(options({ saveBaseline: true, rule, adr: Option.some("docs/adr/nope.md") }), d))
        expect(missing._tag).toBe("AdrMissing")
        expect(describeFailure(missing)).toContain("docs/adr/nope.md")
        expect(yield* Ref.get(calls)).toEqual([])
        expect(yield* (yield* Files).exists(`${ROOT}/${BASELINE_FILE}`)).toBe(false)
      })).pipe(Effect.provide(platform())))

  it.effect("--save-baseline --rule --adr records the ADR, and the rule is explained", () =>
    withEngine([finding("warning", "src/a.ts", 1)], (d) =>
      Effect.gen(function*() {
        const outcome = yield* pipeline(
          options({ saveBaseline: true, rule: Option.some("fake:warning"), adr: Option.some(ADR) }),
          d
        )
        const expected: Baseline = { version: 1, counts: { "fake:warning": { "src/a.ts": 1 } }, adrs: { "fake:warning": ADR } }
        expect(outcome.findings).toEqual([])
        expect(yield* (yield* Files).read(`${ROOT}/${BASELINE_FILE}`)).toBe(encode(expected))
      })).pipe(Effect.provide(platform({ files: { [`${ROOT}/${ADR}`]: "# why\n" } }))))

  it.effect("--save-baseline with --affected is refused before any engine runs", () =>
    withEngine([], (d, calls) =>
      Effect.gen(function*() {
        const error = yield* Effect.flip(pipeline(options({ saveBaseline: true, affected: true }), d))
        expect(error._tag).toBe("SaveRefused")
        expect(yield* Ref.get(calls)).toEqual([])
      })).pipe(Effect.provide(platform())))

  it.effect("growth: a count above the base ref's → one standard:baseline-growth, catalogued", () =>
    withEngine([finding("warning", "src/a.ts", 1), finding("warning", "src/a.ts", 2)], (d) =>
      Effect.gen(function*() {
        const outcome = yield* pipeline(options({ saveBaseline: true, failOnBaselineGrowth: true }), d)
        // Sorted by rule within the file: the growth error, then the warning that no ADR explains fake:warning.
        expect(outcome.findings).toEqual([expect.objectContaining({
          engine: "standard",
          rule: "baseline-growth",
          file: BASELINE_FILE,
          fix: "Fix standard:baseline-growth."
        }), expect.objectContaining({ rule: "baseline-unexplained" })])
      })).pipe(
        Effect.provide(platform({
          atBase: {
            "package.json": `{ "devDependencies": { "typescript": "7.0.2", "@standard/rules": "workspace:*" } }\n`,
            [BASELINE_FILE]: encode({ version: 1, counts: { "fake:warning": { "src/a.ts": 1 } } })
          }
        }))
      ))
})

describe("describeSave", () => {
  const saved: Baseline = { version: 1, counts: { "fake:warning": { "src/a.ts": 2, "src/b.ts": 1 } } }

  it("lists each rule the saved baseline allows", () => {
    expect(describeSave(saved, Option.none())).toBe(
      "Saved .standard/baseline.json. It allows:\n  fake:warning: 3 findings in 2 files"
    )
    expect(describeSave({ version: 1, counts: {} }, Option.none())).toContain("allows none")
  })

  it("with --rule, says what that rule now allows", () => {
    expect(describeSave(saved, Option.some("fake:warning"))).toBe(
      "Saved .standard/baseline.json: it allows fake:warning: 3 findings in 2 files; the other rules' counts are unchanged."
    )
    expect(describeSave(saved, Option.some("fake:error"))).toContain("fake:error has no findings in this run")
  })
})
