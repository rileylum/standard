import { describe, expect, it } from "@effect/vitest"
import { Arbitrary, Cause, Effect, Exit, Layer, Ref, Schema } from "effect"
import { filesLayer, ProcessCalls, processLayer } from "../../platform/testing/index.ts"
import { decode, make } from "./index.ts"
import { recordings } from "./testing/index.ts"

const ROOT = "/fixture"

describe("acl/tsgo decode", () => {
  it.effect("the ts-type-error recording gives one ts:type-error", () =>
    Effect.gen(function*() {
      expect(yield* decode(recordings["violations/ts-type-error"], ROOT)).toEqual([{
        engine: "ts",
        rule: "type-error",
        file: "src/billing/a.ts",
        line: 2,
        col: 14,
        severity: "error",
        message: "TS2322: Type 'string' is not assignable to type 'number'."
      }])
    }))

  it.effect("the clean and floatingEffect recordings give none", () =>
    Effect.gen(function*() {
      expect(yield* decode(recordings.clean, ROOT)).toEqual([])
      expect(yield* decode(recordings["violations/effect-floatingEffect"], ROOT)).toEqual([])
    }))

  it.effect("joins continuation lines, relativises absolute paths and keeps file-less errors on tsconfig.json", () =>
    Effect.gen(function*() {
      const stdout = [
        "/fixture/src/a.ts(3,5): error TS2345: Argument of type 'A' is not assignable to parameter of type 'B'.",
        "  Property 'x' is missing in type 'A'.",
        "error TS5083: Cannot read file '/fixture/tsconfig.base.json'.",
        ""
      ].join("\n")
      expect(yield* decode({ stdout, stderr: "", code: 2 }, ROOT)).toEqual([
        {
          engine: "ts",
          rule: "type-error",
          file: "src/a.ts",
          line: 3,
          col: 5,
          severity: "error",
          message:
            "TS2345: Argument of type 'A' is not assignable to parameter of type 'B'.\nProperty 'x' is missing in type 'A'."
        },
        {
          engine: "ts",
          rule: "type-error",
          file: "tsconfig.json",
          severity: "error",
          message: "TS5083: Cannot read file '/fixture/tsconfig.base.json'."
        }
      ])
    }))

  it.effect("a failing exit with nothing readable is EngineFailed", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(decode({ stdout: "", stderr: "boom", code: 1 }, ROOT))
      expect(error._tag).toBe("EngineFailed")
      expect(error.message).toContain("boom")
      const crash = yield* Effect.flip(decode({ stdout: "", stderr: "", code: 134 }, ROOT))
      expect(crash._tag).toBe("EngineFailed")
    }))
})

const positive = Arbitrary.map(Arbitrary.schema(Schema.Int), (n) => (Math.abs(n) % 5000) + 1)
const oneLine = Arbitrary.map(Arbitrary.schema(Schema.String), (text) => text.replaceAll(/[\r\n]+/g, " ").trim())

describe("acl/tsgo properties", () => {
  it.prop(
    "formatted diagnostics decode back to the same findings",
    {
      file: Schema.Literals(["src/a.ts", "src/billing/index.ts", "/fixture/src/x (copy).ts"]),
      line: positive,
      col: positive,
      code: positive,
      message: oneLine
    },
    ({ code, col, file, line, message }) => {
      const stdout = `${file}(${line},${col}): error TS${code}: ${message}\n`
      const decoded = Effect.runSync(decode({ stdout, stderr: "", code: 2 }, ROOT))
      expect(decoded).toEqual([{
        engine: "ts",
        rule: "type-error",
        file: file.replace("/fixture/", ""),
        line,
        col,
        severity: "error",
        message: `TS${code}: ${message}`
      }])
    }
  )

  it.prop(
    "any output decodes or fails with EngineFailed, never throws or dies",
    { stdout: Schema.String, code: Schema.Int },
    ({ code, stdout }) => {
      const exit = Effect.runSyncExit(decode({ stdout, stderr: "", code }, ROOT))
      if (Exit.isFailure(exit)) {
        const failures = exit.cause.reasons.filter(Cause.isFailReason).map((reason) => reason.error._tag)
        expect(failures).toEqual(["EngineFailed"])
      }
    }
  )
})

describe("acl/tsgo engine", () => {
  it.effect("runs this package's tsc on the whole project at the root, ignoring files", () =>
    Effect.gen(function*() {
      const engine = yield* make
      const findings = yield* engine.run({ root: ROOT, files: ["src/a.ts"] })
      expect(findings).toHaveLength(1)
      const calls = yield* Ref.get(yield* ProcessCalls)
      expect(calls).toEqual([{
        cmd: "tsc",
        args: [
          "-p",
          "tsconfig.json",
          "--noEmit",
          "--noCheck",
          "false",
          "--pretty",
          "false",
          "--generateTrace",
          "null",
          "--tsBuildInfoFile",
          "/tmp/files-layer/tsc.tsbuildinfo"
        ],
        cwd: ROOT,
        bin: { pkg: "typescript", bin: "tsc" }
      }])
    }).pipe(Effect.provide(Layer.mergeAll(processLayer(() => recordings["violations/ts-type-error"]), filesLayer({})))))
})
