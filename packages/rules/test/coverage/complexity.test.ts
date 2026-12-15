import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Ref } from "effect"
import { functionComplexity } from "../../src/acl/fallow/index.ts"
import { complexityRecordings as fallowRuns } from "../../src/acl/fallow/testing/index.ts"
import { cyclomaticAndNpath } from "../../src/acl/oxlint/index.ts"
import { complexityRecordings as oxlintRuns } from "../../src/acl/oxlint/testing/index.ts"
import { filesLayer, ProcessCalls, processLayer } from "../../src/platform/testing/index.ts"

/**
 * The complexity reading as check composes it (src/main.ts): fallow's list with oxlint's numbers. Neither adapter may
 * use the other, so the two are tested together here, over their recorded runs on the same fixture.
 */

const ROOT = "/fixture"
const FIXTURE = "violations/oxlint-eslint-complexity"

const map = { modules: { billing: { path: "src/billing", mayUse: ["platform"] }, platform: { path: "src/platform", mayUse: [] } } }

const reading = functionComplexity(cyclomaticAndNpath)(map, ROOT, [], ["wt"])

/** Both engines as recorded, but for a run given here in the place of one. */
const engines = (runs: Partial<Record<"fallow" | "oxlint", { stdout: string; stderr: string; code: number }>> = {}) =>
  Layer.mergeAll(
    processLayer(({ cmd }) =>
      cmd === "fallow" ? (runs.fallow ?? fallowRuns[FIXTURE]) : (runs.oxlint ?? oxlintRuns[FIXTURE])
    ),
    filesLayer({})
  )

const billing = { file: "src/billing/index.ts", nesting: 0, fileFanIn: 0 }
const platform = { file: "src/platform/index.ts", cognitive: 0, cyclomatic: 1, npath: 1, nesting: 0, fileFanIn: 1 }

/** The fixture's functions, counted by hand: dayName is 13 `if`s in a row, and greet has one `??`. */
const FUNCTIONS = [
  { ...billing, name: "greet", line: 5, col: 54, cognitive: 1, cyclomatic: 2, npath: 2, lines: 4, params: 0 },
  { ...billing, name: "dayName", line: 11, col: 24, cognitive: 13, cyclomatic: 14, npath: 8192, lines: 42, params: 1 },
  { ...platform, name: "readEnv", line: 4, col: 24, lines: 1, params: 1 },
  { ...platform, name: "readEnv › Effect.sync callback", line: 4, col: 89, lines: 1, params: 0 },
  { ...platform, name: "logLine", line: 7, col: 24, lines: 4, params: 1 },
  { ...platform, name: "logLine › Effect.sync callback", line: 8, col: 15, lines: 3, params: 0 }
]
/** What fallow calls the same functions, in the same order: a callback has no name of its own. */
const FALLOW_NAMES = ["greet", "dayName", "readEnv", "<arrow>", "logLine", "<arrow>"]

const byPlace = (a: { file: string; line: number; col: number }, b: { file: string; line: number; col: number }) =>
  a.file.localeCompare(b.file) || a.line - b.line || a.col - b.col

describe("the complexity reading, over both engines", () => {
  it.effect("gives each of fallow's functions oxlint's name, cyclomatic count and NPath", () =>
    Effect.gen(function*() {
      const { functions, ...rest } = yield* reading
      expect([...functions].sort(byPlace)).toEqual(FUNCTIONS)
      expect(rest).toEqual({ oxlintOnly: [] })
    }).pipe(Effect.provide(engines())))

  it.effect("runs fallow health and oxlint once each, in the project", () =>
    Effect.gen(function*() {
      yield* reading
      const calls = yield* Ref.get(yield* ProcessCalls)
      expect(calls.map(({ cmd, cwd }) => `${cmd} in ${cwd}`).sort()).toEqual([`env in ${ROOT}`, `fallow in ${ROOT}`])
      const argsOf = (name: string) => calls.find(({ cmd }) => cmd === name)?.args
      expect(argsOf("fallow")).toEqual([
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
      ])
      expect(argsOf("env")).toEqual([
        expect.stringMatching(/^OXLINT_TSGOLINT_PATH=\//u),
        process.execPath,
        expect.stringMatching(/\/oxlint$/u),
        "-c",
        "/tmp/files-layer/oxlint.json",
        "-f",
        "json",
        "--ignore-path",
        expect.stringMatching(/\/oxlint\/ignore$/u),
        "--ignore-pattern",
        "wt/**",
        "--ignore-pattern",
        "**/node_modules/**"
      ])
    }).pipe(Effect.provide(engines())))

  it.effect("oxlint fails → fallow's columns and its names, null for oxlint's two, and the reason", () =>
    Effect.gen(function*() {
      const { functions, ...rest } = yield* reading
      expect([...functions].sort(byPlace)).toEqual(
        FUNCTIONS.map((one, index) => ({ ...one, name: FALLOW_NAMES[index], cyclomatic: null, npath: null }))
      )
      expect(rest).toEqual({ oxlintOnly: [], oxlintUnavailable: "oxlint exited 101: panic" })
    }).pipe(Effect.provide(engines({ oxlint: { stdout: "", stderr: "panic", code: 101 } }))))

  it.effect("fallow fails → no reading, though oxlint's numbers could be read", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(reading)
      expect(`${error.engine}: ${error.message}`).toBe("fallow: fallow health exited 2: down")
    }).pipe(Effect.provide(engines({ fallow: { stdout: "", stderr: "down", code: 2 } }))))
})
