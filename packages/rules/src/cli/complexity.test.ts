import { NodeServices } from "@effect/platform-node"
import { describe, expect, it } from "@effect/vitest"
import { Console, Effect, Layer, Option, Ref, Schema } from "effect"
import { TestConsole } from "effect/testing"
import { BASELINE_FILE } from "../baseline/index.ts"
import { EngineFailed } from "../findings/index.ts"
import type { Finding, FunctionComplexity } from "../findings/index.ts"
import { Files } from "../platform/index.ts"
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
  nesting: 0,
  lines: 3,
  params: 0
})

const mild = row("src/app/index.ts", "mild", 2)
const worst = row("src/b.ts", "worst", 9)
const middling = row("src/app/index.ts", "middling", 5)

/** The rows as the reading gives them: not in order. */
const ROWS = [mild, worst, middling]

const measuring = (d: RunDeps): RunDeps => ({ ...d, complexity: () => Effect.succeed(ROWS) })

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
  complexity: Schema.Array(Schema.Struct({ name: Schema.String }))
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
        "  src/b.ts:1 worst — cognitive 9, cyclomatic 1, nesting 0, 3 lines",
        "  src/app/index.ts:1 middling — cognitive 5, cyclomatic 1, nesting 0, 3 lines",
        "  src/app/index.ts:1 mild — cognitive 2, cyclomatic 1, nesting 0, 3 lines"
      ].join("\n"))
    }))

  it.effect("--affected keeps only the functions in the changed files", () =>
    Effect.gen(function*() {
      const { stdout } = yield* runWith(["--complexity", "--affected", "--format", "json"], [], measuring)
      expect(listed(stdout)).toEqual(["middling", "mild"])
    }))

  it.effect("the findings alone decide the exit code: an error → 1, none → 0", () =>
    Effect.gen(function*() {
      expect((yield* runWith(["--complexity"], [finding("error", "src/a.ts", 1)], measuring)).code).toBe(1)
      expect((yield* runWith(["--complexity"], [], measuring)).code).toBe(0)
    }))

  it.effect("--affected with no changed files → an empty list, without taking the reading", () =>
    withEngine([], (d) =>
      Effect.gen(function*() {
        const taken = yield* Ref.make(0)
        const counting: RunDeps = { ...d, complexity: () => Ref.update(taken, (n) => n + 1).pipe(Effect.as(ROWS)) }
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
              return []
            })
        })
        expect(yield* Ref.get(seen)).toEqual([["app"], ROOT, ["apps/a"], ["wt"], 1])
      })).pipe(Effect.provide(platform({
        worktrees: ["wt"],
        untracked: ["apps/a/package.json"],
        files: { [`${ROOT}/apps/a/package.json`]: "{}\n", [`${ROOT}/pnpm-workspace.yaml`]: "packages:\n  - apps/*\n" }
      }))))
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
