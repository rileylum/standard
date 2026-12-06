import { describe, expect, it } from "@effect/vitest"
import { Arbitrary, Cause, Effect, Exit, Layer, Ref, Schema } from "effect"
import { filesLayer, ProcessCalls, processLayer } from "../../platform/testing/index.ts"
import { decode, decodeWorktreeImports, make } from "./index.ts"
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

describe("acl/tsgo: standard:worktree-import (design R1, review 2)", () => {
  /** --explainFiles output shaped as tsc 7.0.2 prints it: paths relative to the root, or outside it, reasons indented. */
  const EXPLAINED = [
    "../node_modules/typescript/lib/lib.es5.d.ts",
    "   Library referenced via 'es5' from file '../node_modules/typescript/lib/lib.es2015.d.ts'",
    ".claude/worktrees/agent-x/src/deep.ts",
    "   Imported via \"./deep.ts\" from file '.claude/worktrees/agent-x/src/x.ts'",
    ".claude/worktrees/agent-x/src/x.ts",
    "   Imported via \"../.claude/worktrees/agent-x/src/x.ts\" from file 'src/index.ts'",
    "   Imported via \"../.claude/worktrees/agent-x/src/x.ts\" from file '/fixture/src/b.ts' with packageId 'x/src/x.ts@1.0.0'",
    "   Matched by include pattern '**/*' in 'tsconfig.json'",
    "wt/types.d.ts",
    "   Referenced via '../wt/types.d.ts' from file 'src/index.ts'",
    "src/index.ts",
    "   Matched by include pattern 'src' in 'tsconfig.json'",
    "   File is ECMAScript module because 'package.json' has field \"type\" with value \"module\"",
    "src/b.ts",
    "   Imported via \"./b.ts\" from file 'src/index.ts'",
    ""
  ].join("\n")
  const WORKTREES = [".claude/worktrees/agent-x", "wt"]

  it.effect("one finding per project file that brings in a worktree's file; a worktree's own imports and its include aren't", () =>
    Effect.gen(function*() {
      const findings = yield* decodeWorktreeImports({ stdout: EXPLAINED, stderr: "", code: 0 }, ROOT, WORKTREES)
      expect(findings.map((finding) => [finding.engine, finding.rule, finding.file, finding.severity])).toEqual([
        ["standard", "worktree-import", "src/index.ts", "error"],
        ["standard", "worktree-import", "src/b.ts", "error"],
        ["standard", "worktree-import", "src/index.ts", "error"]
      ])
      expect(findings[0]?.message).toBe(
        "src/index.ts brings in .claude/worktrees/agent-x/src/x.ts (imported via \"../.claude/worktrees/agent-x/src/x.ts\"), " +
          "which is inside .claude/worktrees/agent-x/, a linked git worktree: another checkout of the project, which check leaves out."
      )
      expect(findings[2]?.message).toContain("src/index.ts brings in wt/types.d.ts (referenced via '../wt/types.d.ts')")
      expect(findings.every((finding) => finding.line === undefined)).toBe(true)
    }))

  it.effect("with no worktree folder among the reached files → none; a failing exit is EngineFailed", () =>
    Effect.gen(function*() {
      expect(yield* decodeWorktreeImports({ stdout: EXPLAINED, stderr: "", code: 0 }, ROOT, ["lib"])).toEqual([])
      const error = yield* Effect.flip(decodeWorktreeImports({ stdout: "", stderr: "boom", code: 1 }, ROOT, WORKTREES))
      expect(error._tag).toBe("EngineFailed")
      expect(error.message).toContain("boom")
    }))

  it.effect("the engine runs the explain pass only when there are worktrees, and adds its findings to the type errors", () =>
    Effect.gen(function*() {
      const engine = yield* make
      expect(yield* engine.run({ root: ROOT })).toHaveLength(1)
      expect((yield* Ref.get(yield* ProcessCalls)).map((call) => call.args.includes("--explainFiles"))).toEqual([false])
      const findings = yield* engine.run({ root: ROOT, worktrees: WORKTREES })
      expect(findings.map((finding) => finding.rule)).toEqual(["type-error", "worktree-import", "worktree-import", "worktree-import"])
      const later = (yield* Ref.get(yield* ProcessCalls)).slice(1)
      expect(later.filter((call) => call.args.includes("--explainFiles")).map((call) => [call.args, call.cwd])).toEqual([
        [["-p", "tsconfig.json", "--listFilesOnly", "--explainFiles"], ROOT]
      ])
      expect(later.filter((call) => call.args.includes("--noEmit"))).toHaveLength(1)
    }).pipe(Effect.provide(Layer.mergeAll(
      processLayer((call) =>
        call.args.includes("--explainFiles") ? { stdout: EXPLAINED, stderr: "", code: 0 } : recordings["violations/ts-type-error"]
      ),
      filesLayer({})
    ))))
})
