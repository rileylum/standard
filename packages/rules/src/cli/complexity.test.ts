import { NodeServices } from "@effect/platform-node"
import { describe, expect, it } from "@effect/vitest"
import { Console, Effect, Layer, Option, Ref, Schema } from "effect"
import { TestConsole } from "effect/testing"
import { BASELINE_FILE } from "../baseline/index.ts"
import { EngineFailed } from "../findings/index.ts"
import type { ComplexityReading, Finding, FunctionComplexity } from "../findings/index.ts"
import { Files } from "../platform/index.ts"
import { ProcessCalls } from "../platform/testing/index.ts"
import { pipeline, run } from "./index.ts"
import type { RunDeps } from "./index.ts"
import { finding, options, platform, ROOT, withEngine } from "./testing/index.ts"

/** check --complexity: the list beside the findings, which it never changes. */

const row = (file: string, name: string, cognitive: number): FunctionComplexity => ({
  file,
  name,
  line: 1,
  col: 1,
  cognitive,
  cyclomatic: 1,
  npath: 2,
  nesting: 0,
  lines: 3,
  params: 0,
  fileFanIn: 4
})

const mild = row("src/app/index.ts", "mild", 2)
const worst = row("src/b.ts", "worst", 9)
const middling = row("src/app/index.ts", "middling", 5)

/** The reading: its functions not in order, and a place in each of the two files where only oxlint has a function. */
const READING: ComplexityReading = {
  functions: [mild, worst, middling],
  oxlintOnly: [{ file: "src/app/index.ts", line: 7, col: 3 }, { file: "src/b.ts", line: 8, col: 3 }]
}

const measuring = (d: RunDeps): RunDeps => ({ ...d, complexity: () => Effect.succeed(READING) })

/** A reading with fallow's functions alone, whose reason spans two lines as a tool's output can. */
const withoutOxlint = (d: RunDeps): RunDeps => ({
  ...d,
  complexity: () =>
    Effect.succeed({
      functions: READING.functions.map((one) => ({ ...one, cyclomatic: null, npath: null })),
      oxlintOnly: [],
      oxlintUnavailable: "oxlint exited 101:\n  panic\n"
    })
})

const failing = (d: RunDeps): RunDeps => ({
  ...d,
  complexity: () => Effect.fail(new EngineFailed({ engine: "fallow", message: "fallow health exited 2: no config" }))
})

const testLayer = Layer.mergeAll(platform(), NodeServices.layer)

/** One run over a fake engine giving findings, with a console of its own: its exit code and what it printed. */
const runWith = (argv: ReadonlyArray<string>, findings: ReadonlyArray<Finding>, change: (d: RunDeps) => RunDeps) =>
  withEngine(findings, (d) =>
    Effect.gen(function*() {
      const printed = yield* TestConsole.make
      const code = yield* run(["--root", ROOT, ...argv], change(d)).pipe(Effect.provideService(Console.Console, printed))
      return { code, stdout: (yield* printed.logLines).join("\n"), stderr: (yield* printed.errorLines).join("\n") }
    })).pipe(Effect.provide(testLayer))

const decodeOutput = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({
  complexity: Schema.Array(Schema.Struct({ name: Schema.String })),
  unmatched: Schema.NullOr(Schema.Record(Schema.String, Schema.Int)),
  oxlintUnavailable: Schema.optionalKey(Schema.String)
})))

const listed = (stdout: string): ReadonlyArray<string> => decodeOutput(stdout).complexity.map(({ name }) => name)

describe("check without --complexity", () => {
  it.effect("never takes the reading, and prints what it always has", () =>
    Effect.gen(function*() {
      const human = yield* runWith([], [finding("warning", "src/a.ts", 1)], failing)
      expect(human).toEqual({
        code: 0,
        stdout: "Warnings, by rule (--warnings lists each one):\n  1 warning  fake:warning  Fix: Fix fake:warning.\n\n0 errors, 1 warning",
        stderr: ""
      })
      const json = yield* runWith(["--format", "json"], [], failing)
      expect(json).toEqual({ code: 0, stdout: "{\n  \"findings\": [],\n  \"slack\": []\n}", stderr: "" })
    }))

  for (const argv of [[], ["--affected"], ["--format", "json"]]) {
    it.effect(`${["check", ...argv].join(" ")} runs one process beside the engines, the edges pass, and never the reading`, () =>
      withEngine([finding("error", "src/a.ts", 1)], (d) =>
        Effect.gen(function*() {
          const taken = yield* Ref.make(0)
          const counting: RunDeps = { ...d, complexity: () => Ref.update(taken, (n) => n + 1).pipe(Effect.as(READING)) }
          expect(yield* run(["--root", ROOT, ...argv], counting)).toBe(1)
          expect(yield* Ref.get(taken)).toBe(0)
          // As recorded before --complexity ran oxlint (fcce63d), for the same input.
          expect(yield* Ref.get(yield* ProcessCalls)).toEqual([{
            cmd: "fallow",
            args: ["architecture", "-c", ".standard/fallow-edges.json", "--format", "json", "--quiet", "--no-cache"],
            cwd: ROOT,
            bin: { pkg: "fallow", bin: "fallow" }
          }])
        })).pipe(Effect.provide(testLayer)))
  }

  it.effect("the outcome has no list", () =>
    withEngine([], (d) =>
      Effect.gen(function*() {
        expect(Option.isNone((yield* pipeline(options(), failing(d))).complexity)).toBe(true)
      })).pipe(Effect.provide(testLayer)))
})

describe("check --complexity", () => {
  it.effect("json lists every function, worst first; human output names them after the summary", () =>
    Effect.gen(function*() {
      const json = yield* runWith(["--complexity", "--format", "json"], [], measuring)
      expect(listed(json.stdout)).toEqual(["worst", "middling", "mild"])
      const human = yield* runWith(["--complexity"], [], measuring)
      expect(human.stdout).toBe([
        "0 errors, 0 warnings",
        "",
        "Most complex functions (advice, not a gate; --format json lists all 3; see node_modules/@standard/rules/docs/complexity.md):",
        "  src/b.ts:1 worst — cognitive 9, cyclomatic 1, npath 2, nesting 0, 3 lines, file fan-in 4",
        "  src/app/index.ts:1 middling — cognitive 5, cyclomatic 1, npath 2, nesting 0, 3 lines, file fan-in 4",
        "  src/app/index.ts:1 mild — cognitive 2, cyclomatic 1, npath 2, nesting 0, 3 lines, file fan-in 4",
        "Functions fallow and oxlint didn't match: 2 only in oxlint, not listed."
      ].join("\n"))
      expect([json.stderr, human.stderr]).toEqual(["", ""])
    }))

  it.effect("json has every field of a function, and how many the two engines didn't match", () =>
    Effect.gen(function*() {
      const { stdout } = yield* runWith(["--complexity", "--format", "json"], [], measuring)
      expect(JSON.parse(stdout)).toEqual({
        findings: [],
        slack: [],
        complexity: [worst, middling, mild],
        unmatched: { fallowOnly: 0, oxlintOnly: 2, npathMissing: 0 }
      })
    }))

  it.effect("--affected keeps only the functions in the changed files, and counts only theirs", () =>
    Effect.gen(function*() {
      const { stdout } = yield* runWith(["--complexity", "--affected", "--format", "json"], [], measuring)
      expect(listed(stdout)).toEqual(["middling", "mild"])
      expect(decodeOutput(stdout).unmatched).toEqual({ fallowOnly: 0, oxlintOnly: 1, npathMissing: 0 })
    }))

  for (const [reading, change] of [["is complete", measuring], ["lacks oxlint's numbers", withoutOxlint], ["fails", failing]] as const) {
    it.effect(`the findings alone decide the exit code, as without the flag, when the reading ${reading}`, () =>
      Effect.gen(function*() {
        for (const [findings, code] of [[[finding("error", "src/a.ts", 1)], 1], [[finding("warning", "src/a.ts", 1)], 0], [[], 0]] as const) {
          expect((yield* runWith([], findings, change)).code).toBe(code)
          expect((yield* runWith(["--complexity"], findings, change)).code).toBe(code)
        }
      }))
  }

  it.effect("--affected with no changed files → an empty list, without taking the reading", () =>
    withEngine([], (d) =>
      Effect.gen(function*() {
        const taken = yield* Ref.make(0)
        const counting: RunDeps = { ...d, complexity: () => Ref.update(taken, (n) => n + 1).pipe(Effect.as(READING)) }
        const printed = yield* TestConsole.make
        const code = yield* run(["--root", ROOT, "--complexity", "--affected"], counting).pipe(
          Effect.provideService(Console.Console, printed)
        )
        expect(code).toBe(0)
        expect(yield* printed.logLines).toEqual(["0 errors, 0 warnings\n\nNo functions in the changed files."])
        expect(yield* Ref.get(taken)).toBe(0)
      })).pipe(Effect.provide(Layer.mergeAll(platform({ changed: [] }), NodeServices.layer))))

  it.effect("the reading gets the root, package roots and worktrees the engines got, after they ran", () =>
    withEngine([], (d, calls) =>
      Effect.gen(function*() {
        const seen = yield* Ref.make<ReadonlyArray<unknown>>([])
        yield* pipeline(options({ complexity: true }), {
          ...d,
          complexity: (map, root, packageRoots, worktrees) =>
            Effect.gen(function*() {
              const engineRuns = (yield* Ref.get(calls)).length
              yield* Ref.set(seen, [Object.keys(map.modules), root, packageRoots, worktrees, engineRuns])
              return READING
            })
        })
        expect(yield* Ref.get(seen)).toEqual([["app"], ROOT, ["apps/a"], ["wt"], 1])
      })).pipe(Effect.provide(platform({
        worktrees: ["wt"],
        untracked: ["apps/a/package.json"],
        files: { [`${ROOT}/apps/a/package.json`]: "{}\n", [`${ROOT}/pnpm-workspace.yaml`]: "packages:\n  - apps/*\n" }
      }))))
})

describe("check --complexity when oxlint's numbers can't be read", () => {
  const REASON = "oxlint exited 101: panic"

  it.effect("human output lists fallow's functions and says what wasn't measured; the reason is one line on stderr", () =>
    Effect.gen(function*() {
      const { stderr, stdout } = yield* runWith(["--complexity"], [], withoutOxlint)
      expect(stderr).toBe(`cyclomatic and npath unavailable: ${REASON}`)
      expect(stdout.split("\n").slice(3)).toEqual([
        "  src/b.ts:1 worst — cognitive 9, cyclomatic not measured, npath not measured, nesting 0, 3 lines, file fan-in 4",
        "  src/app/index.ts:1 middling — cognitive 5, cyclomatic not measured, npath not measured, nesting 0, 3 lines, file fan-in 4",
        "  src/app/index.ts:1 mild — cognitive 2, cyclomatic not measured, npath not measured, nesting 0, 3 lines, file fan-in 4"
      ])
    }))

  it.effect("json has the functions with null for both, null for the counts, and the reason on one line beside them", () =>
    Effect.gen(function*() {
      const { stderr, stdout } = yield* runWith(["--complexity", "--format", "json"], [], withoutOxlint)
      expect(JSON.parse(stdout)).toEqual({
        findings: [],
        slack: [],
        complexity: [worst, middling, mild].map((one) => ({ ...one, cyclomatic: null, npath: null })),
        unmatched: null,
        oxlintUnavailable: REASON
      })
      expect(stderr).toBe(`cyclomatic and npath unavailable: ${REASON}`)
    }))
})

describe("check --complexity when the reading fails", () => {
  it.effect("a reading that fails → the findings and exit code of a run without the flag, and the reason on stderr", () =>
    Effect.gen(function*() {
      const note = "complexity list unavailable: fallow health exited 2: no config"
      const error = [finding("error", "src/a.ts", 1)]
      const plain = yield* runWith([], error, failing)
      expect(plain.code).toBe(1)
      expect(yield* runWith(["--complexity"], error, failing)).toEqual({ ...plain, stderr: note })
      expect(yield* runWith(["--complexity"], [], failing)).toEqual({ code: 0, stdout: "0 errors, 0 warnings", stderr: note })
    }))

  it.effect("a reading that fails → json has the reason under complexityUnavailable, and no complexity", () =>
    Effect.gen(function*() {
      const json = yield* runWith(["--complexity", "--format", "json"], [], failing)
      expect(json.code).toBe(0)
      expect(json.stdout).toBe(
        "{\n  \"findings\": [],\n  \"slack\": [],\n  \"complexityUnavailable\": \"fallow health exited 2: no config\"\n}"
      )
    }))

  it.effect("a reason over several lines is one line on stderr", () =>
    Effect.gen(function*() {
      const { stderr } = yield* runWith(["--complexity"], [], (d) => ({
        ...d,
        complexity: () => Effect.fail(new EngineFailed({ engine: "fallow", message: "unreadable output:\n  at findings\n" }))
      }))
      expect(stderr).toBe("complexity list unavailable: unreadable output: at findings")
    }))

  it.effect("with --save-baseline the saved counts are the findings' alone, whether or not the reading fails", () =>
    withEngine([finding("warning", "src/a.ts", 1)], (d) =>
      Effect.gen(function*() {
        const files = yield* Files
        const saving = options({ complexity: true, saveBaseline: true })
        const counts = Option.some({ "fake:warning": { "src/a.ts": 1 } })
        const unread = yield* pipeline(saving, failing(d))
        expect(Option.map(unread.saved, (saved) => saved.counts)).toEqual(counts)
        expect(yield* files.exists(`${ROOT}/${BASELINE_FILE}`)).toBe(true)
        const read = yield* pipeline(saving, measuring(d))
        expect(Option.map(read.saved, (saved) => saved.counts)).toEqual(counts)
      })).pipe(Effect.provide(testLayer)))
})
