import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Ref } from "effect"
import { Files, ProcessFailed } from "../../platform/index.ts"
import { filesLayer, ProcessCalls, processLayer } from "../../platform/testing/index.ts"
import { cyclomaticAndNpath, decodeNumbers } from "./index.ts"
import { complexityRecordings } from "./testing/index.ts"

const ROOT = "/fixture"

/** A diagnostic of one of the reading's two rules on src/a.ts, at line 3 unless given. */
const diagnostic = (code: string, message: string, column: number, line = 3) => ({
  message,
  code,
  severity: "warning",
  filename: "src/a.ts",
  labels: [{ span: { line, column } }]
})
const complexity = (who: string, count: number, column: number, line?: number) =>
  diagnostic("eslint(complexity)", `${who} has a complexity of ${count}. Maximum allowed is 0.`, column, line)
const npath = (count: number, column: number, line?: number) => diagnostic("standard(npath)", `npath ${count}`, column, line)

/** A run of oxlint that reports the given diagnostics. */
const reporting = (...diagnostics: ReadonlyArray<object>) => ({ stdout: JSON.stringify({ diagnostics }), stderr: "", code: 1 })

describe("decodeNumbers", () => {
  it.effect("the recordings give each function's cyclomatic count and NPath, where the function starts", () =>
    Effect.gen(function*() {
      const score = yield* decodeNumbers(complexityRecordings["violations/fallow-high-cognitive-complexity"], ROOT)
      expect(score).toContainEqual({ file: "src/billing/score.ts", line: 2, col: 22, cyclomatic: 7, npath: 7 })
      expect(score).toContainEqual({ file: "src/billing/index.ts", line: 6, col: 54, cyclomatic: 2, npath: 2 })
      expect(score).toHaveLength(6)
      // 13 `if`s in a row: one more than that is the cyclomatic count, and 2 to the 13th the NPath.
      const dayName = yield* decodeNumbers(complexityRecordings["violations/oxlint-eslint-complexity"], ROOT)
      expect(dayName).toContainEqual({ file: "src/billing/index.ts", line: 11, col: 24, cyclomatic: 14, npath: 8192 })
    }))

  it.effect("a class field that holds a function is reported twice at one place: the function's numbers count, in either order", () =>
    Effect.gen(function*() {
      const initializer = complexity("class field initializer", 1, 11)
      const held = complexity("method `total`", 5, 11)
      const expected = [{ file: "src/a.ts", line: 3, col: 11, cyclomatic: 5, npath: 6 }]
      expect(yield* decodeNumbers(reporting(initializer, held, npath(6, 11)), ROOT)).toEqual(expected)
      expect(yield* decodeNumbers(reporting(npath(6, 11), held, initializer), ROOT)).toEqual(expected)
    }))

  it.effect("a field that holds no function is given too, without an NPath, so that it can be counted", () =>
    Effect.gen(function*() {
      expect(yield* decodeNumbers(reporting(complexity("class field initializer", 2, 11)), ROOT)).toEqual([
        { file: "src/a.ts", line: 3, col: 11, cyclomatic: 2, npath: null }
      ])
    }))

  it.effect("the NPath is the one at the same line and column; a place with an NPath alone is no function of the list", () =>
    Effect.gen(function*() {
      const result = reporting(complexity("function `f`", 4, 8), npath(9, 9), npath(8, 8, 4), npath(5, 8))
      expect(yield* decodeNumbers(result, ROOT)).toEqual([{ file: "src/a.ts", line: 3, col: 8, cyclomatic: 4, npath: 5 }])
    }))

  it.effect("a plugin that failed on a file, or a file that doesn't parse, costs that file's numbers alone", () =>
    Effect.gen(function*() {
      const broken = { message: "Error running JS plugin.", severity: "error", filename: "src/b.ts", labels: [] }
      expect(yield* decodeNumbers(reporting(broken, complexity("function `f`", 4, 8)), ROOT)).toEqual([
        { file: "src/a.ts", line: 3, col: 8, cyclomatic: 4, npath: null }
      ])
    }))

  it.effect("an absolute path is given relative to the root", () =>
    Effect.gen(function*() {
      const absolute = { ...complexity("function `f`", 4, 8), filename: `${ROOT}/src/a.ts` }
      expect((yield* decodeNumbers(reporting(absolute), ROOT)).map(({ file }) => file)).toEqual(["src/a.ts"])
    }))

  it.effect("a project with nothing to lint has no functions", () =>
    Effect.gen(function*() {
      const nothing = { stdout: "No files found to lint. Please check your paths and ignore patterns.\n{}", stderr: "", code: 1 }
      expect(yield* decodeNumbers(nothing, ROOT)).toEqual([])
    }))

  for (
    const [why, result, message] of [
      [
        "words a complexity differently",
        reporting(diagnostic("eslint(complexity)", "`f` is too complex: 4.", 8)),
        "unreadable oxlint complexity message: `f` is too complex: 4."
      ],
      [
        "words an NPath differently",
        reporting(complexity("function `f`", 4, 8), diagnostic("standard(npath)", "npath of 4", 8)),
        "unreadable oxlint npath message: npath of 4"
      ],
      [
        "doesn't say where the function is",
        reporting({ ...complexity("function `f`", 4, 8), labels: [] }),
        "unreadable oxlint complexity message: function `f` has a complexity of 4. Maximum allowed is 0."
      ],
      [
        "prints no JSON",
        { stdout: "Failed to load JS plugin", stderr: "", code: 1 },
        "unreadable oxlint output (exit 1): Failed to load JS plugin"
      ],
      ["crashes", { stdout: "", stderr: "panic", code: 101 }, "oxlint exited 101: panic"]
    ] as const
  ) {
    it.effect(`oxlint ${why} → EngineFailed, never a list of nulls`, () =>
      Effect.gen(function*() {
        const error = yield* Effect.flip(decodeNumbers(result, ROOT))
        expect(error.engine).toBe("oxlint")
        expect(error.message).toBe(message)
      }))
  }
})

describe("cyclomaticAndNpath", () => {
  const CONFIG_FILE = "/tmp/files-layer/oxlint.json"

  it.effect("runs oxlint once on the whole project, with a config of its own that holds the two rules alone", () =>
    Effect.gen(function*() {
      const functions = yield* cyclomaticAndNpath(ROOT, ["wt", "!old"])
      expect(functions).toContainEqual({ file: "src/billing/index.ts", line: 11, col: 24, cyclomatic: 14, npath: 8192 })

      const [call, ...others] = yield* Ref.get(yield* ProcessCalls)
      expect(others).toEqual([])
      expect(call?.cmd).toBe("env")
      expect(call?.cwd).toBe(ROOT)
      expect(call?.args.slice(0, 3)).toEqual([
        expect.stringMatching(/^OXLINT_TSGOLINT_PATH=\//u),
        process.execPath,
        expect.stringMatching(/\/oxlint$/u)
      ])
      expect(call?.args.slice(3)).toEqual([
        "-c",
        CONFIG_FILE,
        "-f",
        "json",
        "--ignore-path",
        expect.stringMatching(/\/oxlint\/ignore$/u),
        "--ignore-pattern",
        "wt/**",
        "--ignore-pattern",
        String.raw`[\!]old/**`,
        "--ignore-pattern",
        "**/node_modules/**"
      ])

      const config = JSON.parse(yield* (yield* Files).read(CONFIG_FILE))
      expect(config).toEqual({
        plugins: [],
        categories: { correctness: "off" },
        jsPlugins: [{ name: "standard", specifier: expect.stringMatching(/\/oxlint\/plugins\/standard\/index\.js$/u) }],
        rules: { complexity: ["warn", { max: 0 }], "standard/npath": "warn" }
      })
    }).pipe(Effect.provide(Layer.mergeAll(
      processLayer(() => complexityRecordings["violations/oxlint-eslint-complexity"]),
      filesLayer({})
    ))))

  it.effect("oxlint can't be started → EngineFailed, with the reason", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(cyclomaticAndNpath(ROOT, []))
      expect(error.engine).toBe("oxlint")
      expect(error.message).toContain("spawn env ENOENT")
    }).pipe(Effect.provide(Layer.mergeAll(
      processLayer(() => Effect.fail(new ProcessFailed({ command: "env", message: "spawn env ENOENT" }))),
      filesLayer({})
    ))))
})
