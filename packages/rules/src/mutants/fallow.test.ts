import { describe, expect, it } from "@effect/vitest"
import { Effect, Exit } from "effect"
import type { Schema } from "effect"
import { decodeFallow } from "./index.ts"
import { ONE, reported, TWO } from "./testing/index.ts"

/** fallow's report, read and put in our terms (design §5's table), from recorded fallow 3.52.0 output. */

const decoded = (report: Schema.Json, code = 0) => decodeFallow(reported(report, code))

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

  it.effect("pending is not listed: counted in mutants, and in notRun with one warning when fallow's time cap stopped it", () =>
    Effect.gen(function*() {
      const limited = yield* decoded(withMutants([{ ...MUTANT, status: "killed" }, { ...MUTANT, status: "pending" }]))
      expect([limited.mutants.length, limited.listed, limited.run, limited.notRun, limited.sampled, limited.warnings]).toEqual([1, 2, 1, 0, true, []])
      const capped = yield* decoded(withMutants([
        { ...MUTANT, status: "pending", pending_reason: "mutant-time-cap" },
        { ...MUTANT, status: "pending", pending_reason: "mutant-time-cap" }
      ]))
      expect([capped.mutants.length, capped.listed, capped.run, capped.notRun]).toEqual([0, 2, 0, 2])
      expect(capped.warnings).toEqual([
        "fallow's time cap stopped the run before every mutant ran (2 pending at the cap): the committed fallow config sets it (mutation.mutantTimeCap, mutation.timeBudget)"
      ])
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
      const exit = yield* Effect.exit(decodeFallow({ stdout: "", stderr: "Error: the companion did not answer before the watchdog\n", code: 2 }))
      expect(exit).toEqual(Exit.fail(expect.objectContaining({ message: "fallow mutation exited 2: Error: the companion did not answer before the watchdog" })))
      const garbled = yield* Effect.exit(decodeFallow({ stdout: "{", stderr: "", code: 0 }))
      expect(garbled).toEqual(Exit.fail(expect.objectContaining({ message: "fallow mutation exited 0: {" })))
    }))
})
