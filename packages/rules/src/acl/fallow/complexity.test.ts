import { describe, expect, it } from "@effect/vitest"
import { Cause, Effect, Exit, Layer, Ref, Schema } from "effect"
import type { StandardMap } from "../../map/index.ts"
import { Files } from "../../platform/index.ts"
import { filesLayer, ProcessCalls, processLayer } from "../../platform/testing/index.ts"
import { decodeComplexity, functionComplexity } from "./index.ts"
import { complexityRecordings } from "./testing/index.ts"

const recorded = complexityRecordings["violations/fallow-high-cognitive-complexity"]

/** fallow health's answer for one function with no decision points, with the given name and cognitive complexity. */
const healthOf = (name: string, cognitive: number | null) => ({
  stdout: JSON.stringify({
    kind: "health",
    findings: [
      { path: "src/a.ts", name, line: 3, col: 23, cognitive, cyclomatic: 1, line_count: 4, param_count: 2 }
    ]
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
        cyclomatic: 7,
        nesting: 3,
        lines: 21,
        params: 3
      })
      expect(functions).toContainEqual({
        file: "src/billing/index.ts",
        name: "greet",
        line: 6,
        col: 54,
        cognitive: 1,
        cyclomatic: 2,
        nesting: 0,
        lines: 4,
        params: 0
      })
      expect(functions.filter((one) => one.nesting < 0)).toEqual([])
    }))

  it.effect("fallow's column 23 is column 24, and a function with no decision points has nesting 0", () =>
    Effect.gen(function*() {
      expect(yield* decodeComplexity(healthOf("f", 0))).toEqual([
        { file: "src/a.ts", name: "f", line: 3, col: 24, cognitive: 0, cyclomatic: 1, nesting: 0, lines: 4, params: 2 }
      ])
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

describe("functionComplexity", () => {
  it.effect("writes the engine's config, with the package roots and worktrees, then runs fallow health on it", () =>
    Effect.gen(function*() {
      const functions = yield* functionComplexity(map, "/fixture", ["apps/web"], ["wt"])
      expect(functions).toEqual(yield* decodeComplexity(recorded))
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
})
