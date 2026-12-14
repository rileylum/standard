import { describe, expect, it } from "@effect/vitest"
import { Cause, Effect, Exit, Layer, Ref, Schema } from "effect"
import { EngineFailed } from "../../findings/index.ts"
import type { StandardMap } from "../../map/index.ts"
import { Files } from "../../platform/index.ts"
import { filesLayer, ProcessCalls, processLayer } from "../../platform/testing/index.ts"
import { decodeComplexity, functionComplexity } from "./index.ts"
import { complexityRecordings } from "./testing/index.ts"

const recorded = complexityRecordings["violations/fallow-high-cognitive-complexity"]

/**
 * fallow health's answer for one function with no decision points, with the given name and cognitive complexity, and
 * with the files' scores, which fallow leaves out when it has none.
 */
const healthOf = (name: string, cognitive: number | null, scores: object = {}) => ({
  stdout: JSON.stringify({
    kind: "health",
    findings: [
      { path: "src/a.ts", name, line: 3, col: 23, cognitive, cyclomatic: 1, line_count: 4, param_count: 2 }
    ],
    ...scores
  }),
  stderr: "",
  code: 0
})

describe("decodeComplexity", () => {
  it.effect("the recording gives every function's numbers, with the deepest nesting and a 1-based column", () =>
    Effect.gen(function*() {
      const functions = yield* decodeComplexity(recorded)
      expect(functions).toContainEqual({
        file: "src/billing/score.ts",
        name: "score",
        line: 2,
        col: 22,
        cognitive: 16,
        nesting: 3,
        lines: 21,
        params: 3,
        fileFanIn: 1
      })
      expect(functions).toContainEqual({
        file: "src/billing/index.ts",
        name: "greet",
        line: 6,
        col: 54,
        cognitive: 1,
        nesting: 0,
        lines: 4,
        params: 0,
        fileFanIn: 0
      })
      expect(functions.filter((one) => one.nesting < 0)).toEqual([])
    }))

  it.effect("every function of a file has the file's fan-in: billing's index.ts imports the other two files, and nothing imports it", () =>
    Effect.gen(function*() {
      const functions = yield* decodeComplexity(recorded)
      expect(functions.map(({ file, fileFanIn }) => `${file} ${fileFanIn}`).sort()).toEqual([
        "src/billing/index.ts 0",
        "src/billing/score.ts 1",
        ...Array.from({ length: 4 }, () => "src/platform/index.ts 1")
      ])
    }))

  it.effect("fallow's column 23 is column 24, and a function with no decision points has nesting 0", () =>
    Effect.gen(function*() {
      expect(yield* decodeComplexity(healthOf("f", 0, { file_scores: [{ path: "src/a.ts", fan_in: 7 }] }))).toEqual([
        { file: "src/a.ts", name: "f", line: 3, col: 24, cognitive: 0, nesting: 0, lines: 4, params: 2, fileFanIn: 7 }
      ])
    }))

  it.effect("a file fallow gives no score has no fan-in: null, not 0", () =>
    Effect.gen(function*() {
      const other = yield* decodeComplexity(healthOf("f", 0, { file_scores: [{ path: "src/b.ts", fan_in: 7 }] }))
      const none = yield* decodeComplexity(healthOf("f", 0))
      expect([...other, ...none].map(({ fileFanIn }) => fileFanIn)).toEqual([null, null])
    }))

  it.effect("exit 1 carries the functions too", () =>
    Effect.gen(function*() {
      expect(yield* decodeComplexity({ ...recorded, code: 1 })).toEqual(yield* decodeComplexity(recorded))
    }))

  it.effect("exit 2 is EngineFailed carrying fallow's message", () =>
    Effect.gen(function*() {
      const stdout = JSON.stringify({ error: true, message: "failed to load config", exit_code: 2 })
      const error = yield* Effect.flip(decodeComplexity({ stdout, stderr: "", code: 2 }))
      expect(error._tag).toBe("EngineFailed")
      expect(error.message).toBe("fallow health exited 2: failed to load config")
    }))

  it.effect("stdout that isn't JSON, lacks a number or has an empty name is EngineFailed", () =>
    Effect.gen(function*() {
      const garbled = yield* Effect.flip(decodeComplexity({ stdout: "not json", stderr: "", code: 0 }))
      expect(garbled._tag).toBe("EngineFailed")
      const partial = yield* Effect.flip(decodeComplexity(healthOf("f", null)))
      expect(partial._tag).toBe("EngineFailed")
      const unnamed = yield* Effect.flip(decodeComplexity(healthOf("", 0)))
      expect(unnamed._tag).toBe("EngineFailed")
    }))

  it.prop(
    "any output decodes or fails with EngineFailed, never throws or dies",
    { stdout: Schema.String, code: Schema.Int },
    ({ code, stdout }) => {
      const exit = Effect.runSyncExit(decodeComplexity({ stdout, stderr: "", code }))
      if (Exit.isFailure(exit)) {
        expect(exit.cause.reasons.filter(Cause.isFailReason).map((reason) => reason.error._tag)).toEqual(["EngineFailed"])
      }
    }
  )
})

const map: StandardMap = {
  modules: {
    billing: { path: "src/billing", mayUse: ["platform"] },
    platform: { path: "src/platform", mayUse: [] }
  }
}

/** oxlint's name and numbers for score alone, at the place the recording has it. */
const scoreOnly = { file: "src/billing/score.ts", line: 2, col: 22, name: "score by oxlint", cyclomatic: 70, npath: 700 }

const oxlintDown = () => Effect.fail(new EngineFailed({ engine: "oxlint", message: "oxlint exited 101: panic" }))

describe("functionComplexity", () => {
  it.effect("writes the engine's config, with the package roots and worktrees, then runs fallow health on it", () =>
    Effect.gen(function*() {
      const { functions } = yield* functionComplexity(() => Effect.succeed([]))(map, "/fixture", ["apps/web"], ["wt"])
      const listed = yield* decodeComplexity(recorded)
      expect(functions).toEqual(listed.map((one) => ({ ...one, cyclomatic: null, npath: null })))
      expect(yield* Ref.get(yield* ProcessCalls)).toEqual([{
        cmd: "fallow",
        args: [
          "health",
          "-c",
          ".standard/fallow.json",
          "--complexity",
          "--complexity-breakdown",
          "--max-cognitive",
          "0",
          "--max-cyclomatic",
          "0",
          "--report-only",
          "--no-production",
          "--file-scores",
          "--format",
          "json",
          "--quiet",
          "--no-cache"
        ],
        cwd: "/fixture",
        bin: { pkg: "fallow", bin: "fallow" }
      }])
      const written = JSON.parse(yield* (yield* Files).read("/fixture/.standard/fallow.json"))
      expect(written.boundaries.rules).toContainEqual({ from: "billing", allow: ["platform"] })
      expect(written.boundaries.coverage.allowUnmatched).toContain("apps/web/*.config.{ts,mts,cts,js,mjs,cjs}")
      expect(written.ignorePatterns).toContain("wt/**")
    }).pipe(Effect.provide(Layer.mergeAll(processLayer(() => recorded), filesLayer({})))))

  it.effect("reads oxlint's names and numbers for the same root, worktrees left out, and joins them to fallow's functions", () =>
    Effect.gen(function*() {
      const asked = yield* Ref.make<ReadonlyArray<unknown>>([])
      const oxlint = (root: string, worktrees: ReadonlyArray<string>) =>
        Ref.set(asked, [root, worktrees]).pipe(Effect.as([scoreOnly, { ...scoreOnly, line: 9 }]))
      const reading = yield* functionComplexity(oxlint)(map, "/fixture", [], ["wt"])
      expect(yield* Ref.get(asked)).toEqual(["/fixture", ["wt"]])
      expect(reading.functions.filter(({ cyclomatic }) => cyclomatic !== null)).toEqual([{
        file: "src/billing/score.ts",
        name: "score by oxlint",
        line: 2,
        col: 22,
        cognitive: 16,
        cyclomatic: 70,
        npath: 700,
        nesting: 3,
        lines: 21,
        params: 3,
        fileFanIn: 1
      }])
      expect(reading.oxlintOnly).toEqual([{ ...scoreOnly, line: 9 }])
      expect(reading.oxlintUnavailable).toBeUndefined()
    }).pipe(Effect.provide(Layer.mergeAll(processLayer(() => recorded), filesLayer({})))))

  it.effect("oxlint's numbers can't be read → fallow's functions as fallow gives them, without the numbers, and the reason", () =>
    Effect.gen(function*() {
      const reading = yield* functionComplexity(oxlintDown)(map, "/fixture")
      const listed = yield* decodeComplexity(recorded)
      expect(reading.oxlintUnavailable).toBe("oxlint exited 101: panic")
      expect(reading.oxlintOnly).toEqual([])
      expect(reading.functions).toEqual(listed.map((one) => ({ ...one, cyclomatic: null, npath: null })))
    }).pipe(Effect.provide(Layer.mergeAll(processLayer(() => recorded), filesLayer({})))))

  it.effect("fallow's functions can't be read → EngineFailed, whatever oxlint gives", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(functionComplexity(() => Effect.succeed([scoreOnly]))(map, "/fixture"))
      expect(error.engine).toBe("fallow")
      expect(error.message).toBe("fallow health exited 2: down")
    }).pipe(Effect.provide(Layer.mergeAll(processLayer(() => ({ stdout: "", stderr: "down", code: 2 })), filesLayer({})))))
})
