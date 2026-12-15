import { describe, expect, it } from "@effect/vitest"
import { Effect, Exit } from "effect"
import type { Schema } from "effect"
import { decodeFallow } from "./index.ts"
import type { Mutated } from "./index.ts"
import { ONE, reported, TWO } from "./testing/index.ts"

/** fallow's report, read and put in our terms (design §5's table), from recorded fallow 3.52.0 output. */

const decoded = (report: Schema.Json, code = 0, max = 0) => decodeFallow(reported(report, code), { max })

/** A report of ONE's with its mutants replaced. */
const withMutants = (mutants: ReadonlyArray<Schema.Json>, more: { readonly [key: string]: Schema.Json } = {}) => ({ ...ONE, mutants, ...more })

const MUTANT = { mutant_id: "0000000000000001", file: "src/a.ts", line: 3, column: 9, operator: "relational-operator", change: { from: "<", to: "<=" } }

describe("fallow's report: a real one (proof B)", () => {
  it.effect("ONE: each mutant with fallow's id, place, operator and edit text, and our status and reason", () =>
    Effect.gen(function*() {
      const { listed, mutants, notRun, run, sampled, skipped, version, warnings } = yield* decoded(ONE)
      expect(version).toBe("3.52.0")
      expect([listed, run, notRun, sampled]).toEqual([19, 15, 0, false])
      expect([skipped, warnings]).toEqual([[], []])
      const short = mutants.map(({ column, edit, file, line, operator, status, statusReason }) =>
        `${file}:${line}:${column} ${operator} ${edit} → ${status}${statusReason === null ? "" : ` (${statusReason})`}`)
      expect(short).toEqual([
        "src/slow.ts:3:10 relational-operator <expression> → false → killed",
        "src/slow.ts:3:12 relational-operator < → != → survived",
        "src/slow.ts:3:12 relational-operator < → <= → killed",
        "src/slow.ts:4:11 arithmetic-operator + → - → timeout",
        "src/slow.ts:6:10 return-value <expression> → undefined → killed",
        "src/skip.ts:1:39 return-value <expression> → undefined → error (runtime_error: the companion reported a runtime error)",
        "src/skip.ts:1:39 relational-operator <expression> → false → error (runtime_error: the companion reported a runtime error)",
        "src/skip.ts:1:41 relational-operator > → != → survived",
        "src/skip.ts:1:41 relational-operator > → >= → survived",
        "src/strong.ts:1:46 return-value <expression> → undefined → killed",
        "src/strong.ts:1:48 arithmetic-operator + → - → killed",
        "src/strong.ts:3:38 return-value <expression> → undefined → noCoverage (no test runs this line)",
        "src/strong.ts:3:40 arithmetic-operator * → / → noCoverage (no test runs this line)",
        "src/weak.ts:1:35 relational-operator <expression> → false → survived",
        "src/weak.ts:1:35 return-value <expression> → undefined → killed",
        "src/weak.ts:1:37 relational-operator > → >= → survived",
        "src/weak.ts:1:37 relational-operator > → != → survived",
        "src/orphan.ts:1:38 return-value <expression> → undefined → pruned (pruned: dead-code)",
        "src/orphan.ts:1:40 arithmetic-operator - → + → pruned (pruned: dead-code)"
      ])
      expect(mutants.find(({ id }) => id === "e0d8d57b25c58669")).toMatchObject({ killedBy: "src/strong.test.ts::add > adds" })
      expect(mutants.find(({ id }) => id === "525315064e523580")).not.toHaveProperty("killedBy")
    }))

  it.effect("TWO: with two vitest projects, a killer's id starts with its project, and a repeated name keeps fallow's suffix", () =>
    Effect.gen(function*() {
      const { mutants, warnings } = yield* decoded(TWO)
      expect(mutants.map(({ killedBy }) => killedBy)).toEqual(["one::src/twice.test.ts::doubles", "one::src/twice.test.ts::doubles (2)"])
      expect(warnings).toEqual([expect.stringMatching(/^fallow: duplicate-test-ids: 4 dry-run test ids belong to tests with the same title: /u)])
    }))
})

/** A pending mutant, with fallow's reason when it gives one. */
const pending = (reason: string | null = null) => ({ ...MUTANT, status: "pending", pending_reason: reason })

/** Where a report's mutants went: listed, counted, run, stopped by time, left out; and whether some is pending. */
const counts = ({ leftOut, listed, mutants, notRun, run, sampled }: Mutated) => ({ listed: mutants.length, mutants: listed, run, notRun, leftOut, sampled })

/** A run's completion, partial for these reasons. */
const completion = (...reasons: ReadonlyArray<string>) => ({ completion: { status: reasons.length === 0 ? "complete" : "partial", reasons } })

describe("fallow's report: the table, row by row", () => {
  it.effect.each<readonly [fallow: string, ours: string, reason: string | null]>([
    ["killed", "killed", null],
    ["survived", "survived", null],
    ["timeout", "timeout", null],
    ["no_coverage", "noCoverage", "no test runs this line"],
    ["runtime_error", "error", "runtime_error"],
    ["compile_error", "error", "compile_error"],
    ["flaky", "error", "flaky"],
    ["equivalent", "error", "equivalent"],
    ["not_killed_by_target", "error", "not_killed_by_target"],
    ["a_status_of_a_later_fallow", "error", "fallow status a_status_of_a_later_fallow"]
  ])("%s → %s", ([fallow, ours, reason]) =>
    Effect.gen(function*() {
      const { mutants } = yield* decoded(withMutants([{ ...MUTANT, status: fallow }], { errors: [] }))
      expect(mutants.map(({ status, statusReason }) => [status, statusReason])).toEqual([[ours, reason]])
    }))

  it.effect("pruned → pruned, with whatever rule fallow names", () =>
    Effect.gen(function*() {
      const rules = ["dead-code", "framework-config", "side-effect-sink", "generated", "build-tool"]
      const { mutants } = yield* decoded(withMutants(rules.map((rule) => ({ ...MUTANT, status: "pruned", prune_reason: rule }))))
      expect(mutants.map(({ statusReason }) => statusReason)).toEqual(rules.map((rule) => `pruned: ${rule}`))
    }))

  it.effect("pending is not listed: counted in mutants, and in leftOut or notRun, by fallow's reasons (review v4-1 Fix 1)", () =>
    Effect.gen(function*() {
      const unexplained = yield* decoded(withMutants([{ ...MUTANT, status: "killed" }, pending()]))
      expect(counts(unexplained)).toEqual({ listed: 1, mutants: 2, run: 1, notRun: 0, leftOut: 1, sampled: true })
      expect(unexplained.warnings).toEqual([])

      const capped = yield* decoded(withMutants([pending("mutant-time-cap"), pending("mutant-time-cap"), pending("sampled-out")]))
      expect(counts(capped)).toEqual({ listed: 0, mutants: 3, run: 0, notRun: 2, leftOut: 1, sampled: true })
      expect(capped.warnings).toEqual([
        "fallow's time cap stopped 2 mutants before they finished (2 at the per-mutant cap, " +
        "mutation.mutantTimeCap in the committed fallow config; 0 when the run's time budget ran out)"
      ])

      // The time budget leaves the mutants it never reached with no reason.
      const budget = yield* decoded(withMutants([{ ...MUTANT, status: "killed" }, pending(), pending()], completion("time-budget")))
      expect(counts(budget)).toEqual({ listed: 1, mutants: 3, run: 1, notRun: 2, leftOut: 0, sampled: true })
      expect(budget.warnings).toEqual([expect.stringMatching(/^fallow's time cap stopped 2 mutants .+ 2 when the run's time budget ran out/u)])

      const limit = yield* decoded(withMutants([{ ...MUTANT, status: "killed" }, pending(), pending(), pending()], completion("mutant-limit")), 0, 1)
      expect(counts(limit)).toEqual({ listed: 1, mutants: 4, run: 1, notRun: 0, leftOut: 3, sampled: true })
      expect(limit.warnings).toEqual([])

      // --max 3: one ran and one met the cap, so one more was let in and the budget stopped it; the other three were past --max.
      const mutants = [{ ...MUTANT, status: "killed" }, pending("mutant-time-cap"), pending(), pending(), pending(), pending()]
      const both = yield* decoded(withMutants(mutants, completion("mutant-limit", "mutant-time-cap", "time-budget")), 0, 3)
      expect(counts(both)).toEqual({ listed: 1, mutants: 6, run: 1, notRun: 2, leftOut: 3, sampled: true })

      // review v4-5: --max 3 went to one source mutant and two test helper mutants, which the report drops; the two
      // unnamed pending ones were past --max, and the time budget stopped none.
      const helper = { ...MUTANT, file: "src/testing/h.ts", status: "killed" }
      const spent = yield* decoded(withMutants([{ ...MUTANT, status: "killed" }, helper, helper, pending(), pending()], completion("mutant-limit", "time-budget")), 0, 3)
      expect(counts(spent)).toEqual({ listed: 1, mutants: 3, run: 1, notRun: 0, leftOut: 2, sampled: true })
      expect(spent.warnings).toEqual([expect.stringMatching(/^2 mutants fallow made in tests, /u)])
    }))

  it.effect("a file the tests changed, a test that fails without a mutant, and a skipped file each become part of the report", () =>
    Effect.gen(function*() {
      const { skipped, warnings } = yield* decoded(withMutants([], {
        worktree: { checked: true, allow_dirty: false, changed_paths: ["leftover.txt"] },
        baseline_failures: [{ file: "src/a.test.ts", test_id: "src/a.test.ts::fails", message: "AssertionError: no" }],
        skipped_files: [{ path: "src/big.ts", reason: "too-large" }]
      }))
      expect(skipped).toEqual([{ file: "src/big.ts", reason: "too-large" }])
      expect(warnings).toEqual([
        "fallow: the tests changed files in the scratch clone (leftover.txt): kills after it may be false",
        "fallow: a test fails without a mutant (src/a.test.ts::fails: AssertionError: no): the mutants it covers ran without it"
      ])
    }))
})

describe("fallow's report: mutants in tests and the files that serve them (review v4-3 c, v4-4)", () => {
  it.effect("review v4-3 c, as review v4-4 narrowed it: mutants in tests and test-support files are dropped before counting, and the count is said", () =>
    Effect.gen(function*() {
      const helper = { ...MUTANT, file: "packages/rules/src/mutants/testing/index.ts", status: "survived" }
      const fixture = { ...MUTANT, file: "test/fixtures/a.ts", status: "no_coverage" }
      const report = yield* decoded(withMutants([{ ...MUTANT, status: "killed" }, helper, helper, fixture, pending()]))
      expect(report.mutants.map(({ file, status }) => [file, status])).toEqual([["src/a.ts", "killed"]])
      expect(counts(report)).toEqual({ listed: 1, mutants: 2, run: 1, notRun: 0, leftOut: 1, sampled: true })
      expect(report.warnings).toEqual([
        "3 mutants fallow made in tests, declaration files and files under test/, tests/, testing/, fixtures/, dist/ or node_modules/ " +
        "dropped from the report and its counts: packages/rules/src/mutants/testing/index.ts, test/fixtures/a.ts"
      ])
    }))

  it.effect("review v4-4: every other file fallow mutates stays in the report, .vue, .svelte and .astro included", () =>
    Effect.gen(function*() {
      const files = ["src/a.ts", "src/b.vue", "src/c.svelte", "src/d.astro"]
      const report = yield* decoded(withMutants(files.map((file) => ({ ...MUTANT, file, status: "survived" }))))
      expect(report.mutants.map(({ file }) => file)).toEqual(files)
      expect(report.warnings).toEqual([])
    }))

  it.effect("review v4-4: a killer of a dropped mutant (a test helper's) is still among the killers", () =>
    Effect.gen(function*() {
      const helper = { ...MUTANT, file: "src/testing/helper.ts", status: "killed", killed_by: "src/new.test.ts::helper > works" }
      const report = yield* decoded(withMutants([{ ...MUTANT, status: "killed", killed_by: "src/a.test.ts::a" }, helper]))
      expect(report.mutants.map(({ file }) => file)).toEqual(["src/a.ts"])
      expect(report.killers).toEqual(["src/a.test.ts::a", "src/new.test.ts::helper > works"])
    }))
})

describe("fallow's exit", () => {
  it.effect("1 with a report is fallow's score gate: the report stands", () =>
    Effect.gen(function*() {
      expect((yield* decoded(ONE, 1)).scoreGateFailed).toBe(true)
      expect((yield* decoded(ONE, 0)).scoreGateFailed).toBe(false)
    }))

  it.effect("2 is MutantsFailed with fallow's own message, on one line", () =>
    Effect.gen(function*() {
      const unknownProject = {
        error: true,
        message: "the mutation companion init failed: config-load-failed: cannot load the Vitest config: No projects were found. " +
          "Make sure your configuration is correct. The filter matched no projects: nosuch. The projects definition: [\n    {\n        \"name\": \"unit\"\n    }\n].",
        exit_code: 2,
        code: "FALLOW_MUTATION_RUNNER_FAILED"
      }
      const exit = yield* Effect.exit(decoded(unknownProject, 2))
      expect(exit).toEqual(Exit.fail(expect.objectContaining({
        message: expect.stringMatching(/^fallow mutation exited 2: the mutation companion init failed: .+ The filter matched no projects: nosuch\. The projects definition: \[ \{ "name": "unit" \} \]\.$/u)
      })))
    }))

  it.effect("output that isn't a report is MutantsFailed, with what fallow said", () =>
    Effect.gen(function*() {
      const exit = yield* Effect.exit(decodeFallow({ stdout: "", stderr: "Error: the companion crashed\n", code: 2 }))
      expect(exit).toEqual(Exit.fail(expect.objectContaining({ message: "fallow mutation exited 2: Error: the companion crashed" })))
      const garbled = yield* Effect.exit(decodeFallow({ stdout: "{", stderr: "", code: 0 }))
      expect(garbled).toEqual(Exit.fail(expect.objectContaining({ message: "fallow mutation exited 0: {" })))
    }))
})

describe("fallow's report: what it says depends on --vitest-project (review v4-2 Fix 11 and 12)", () => {
  const WATCHDOG = {
    error: true,
    message: "the mutation companion dry_run failed: the companion did not answer before the watchdog",
    exit_code: 2,
    code: "FALLOW_MUTATION_RUNNER_FAILED"
  }

  it.effect("its setup watchdog, with no project named → the message says to pass --vitest-project; with one named, it doesn't", () =>
    Effect.gen(function*() {
      const all = yield* Effect.exit(decodeFallow(reported(WATCHDOG, 2)))
      expect(all).toEqual(Exit.fail(expect.objectContaining({
        message: "fallow mutation exited 2: the mutation companion dry_run failed: the companion did not answer before the watchdog; " +
          "with several vitest projects, pass --vitest-project <name> to run one"
      })))
      const one = yield* Effect.exit(decodeFallow(reported(WATCHDOG, 2), { max: 0, project: "unit" }))
      expect(one).toEqual(Exit.fail(expect.objectContaining({
        message: "fallow mutation exited 2: the mutation companion dry_run failed: the companion did not answer before the watchdog"
      })))
    }))

  it.effect("no_coverage with a project named → the reason names the project, since another project's tests may run the line", () =>
    Effect.gen(function*() {
      const report = withMutants([{ ...MUTANT, status: "no_coverage" }])
      const all = yield* decodeFallow(reported(report))
      expect(all.mutants.map(({ statusReason }) => statusReason)).toEqual(["no test runs this line"])
      const one = yield* decodeFallow(reported(report), { max: 0, project: "unit" })
      expect(one.mutants.map(({ statusReason }) => statusReason)).toEqual(["no test in project unit runs this line"])
    }))
})
