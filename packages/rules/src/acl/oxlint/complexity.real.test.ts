import { describe, expect, it } from "@effect/vitest"
import { Console, Effect, FileSystem, Ref, Schema } from "effect"
import { Process } from "../../platform/index.ts"
import type { ProcessResult } from "../../platform/index.ts"
import {
  check,
  copyFixture,
  git,
  packageDir,
  realLayer,
  RECORDED_ROOT,
  recording,
  renderSkeleton,
  saveRecording,
  write
} from "../../../test/support/index.ts"
import { cyclomaticAndNpath, decodeNumbers } from "./index.ts"
import { complexityRecordingFile, complexityRecordings } from "./testing/index.ts"

const Recording = Schema.fromJsonString(Schema.Struct({
  fixture: Schema.String,
  code: Schema.Int,
  stdout: Schema.String,
  stderr: Schema.String
}))

const placeOf = ({ col, file, line }: { readonly file: string; readonly line: number; readonly col: number }) =>
  `${file}:${line}:${col}`

/** Each function's name and numbers by place, since oxlint's order changes from run to run. */
const byPlace = (functions: Effect.Success<ReturnType<typeof cyclomaticAndNpath>>) =>
  Object.fromEntries(functions.map(({ cyclomatic, name, npath, ...place }) => [placeOf(place), { name, cyclomatic, npath }]))

/** The reading on the project at root, and what each run of a process that it made gave. */
const readingOf = (root: string) =>
  Effect.gen(function*() {
    const process = yield* Process
    const results = yield* Ref.make<ReadonlyArray<ProcessResult>>([])
    const functions = yield* cyclomaticAndNpath(root, []).pipe(
      Effect.provideService(Process, Process.of({
        ...process,
        run: (cmd, args, cwd) =>
          process.run(cmd, args, cwd).pipe(Effect.tap((result) => Ref.update(results, (all) => [...all, result])))
      }))
    )
    return { functions, results: yield* Ref.get(results) }
  })

describe("the reading with real oxlint on fixture copies", () => {
  for (const fixture of Object.keys(complexityRecordings)) {
    it.effect(`${fixture} gives the recorded names and numbers`, () =>
      Effect.gen(function*() {
        const fs = yield* FileSystem.FileSystem
        const root = yield* copyFixture(fixture)
        const { functions, results } = yield* readingOf(root)
        const file = complexityRecordingFile(fixture)
        if (recording) {
          yield* Effect.forEach(results, (result) => saveRecording(file, fixture, result, root))
        }
        expect(results).toHaveLength(1)
        const recorded = yield* Schema.decodeUnknownEffect(Recording)(yield* fs.readFileString(file))
        expect(byPlace(functions)).toEqual(byPlace(yield* decodeNumbers(recorded, RECORDED_ROOT)))
      }).pipe(Effect.provide(realLayer)))
  }

  it.effect("a class field that holds a function has the function's name and numbers, and one that doesn't has no name or NPath", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      yield* write(root, "src/billing/shapes.ts", [
        "export class Shapes {",
        "  count = 1",
        "  readonly total = (n: number): number => {",
        "    if (n > 1) {",
        "      return n",
        "    }",
        "    return n > 0 ? 1 : 0",
        "  }",
        "}",
        ""
      ].join("\n"))
      const functions = byPlace(yield* cyclomaticAndNpath(root, []))
      expect(functions["src/billing/shapes.ts:2:11"]).toEqual({ name: null, cyclomatic: 1, npath: null })
      // One path past the `if` and one through it, times the two of the `?:`.
      expect(functions["src/billing/shapes.ts:3:20"]).toEqual({ name: "Shapes.total", cyclomatic: 3, npath: 4 })
    }).pipe(Effect.provide(realLayer)))

  it.effect("reads the project's own files alone, whatever its ignore files say, and leaves nothing in its tree", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      yield* write(root, ".gitignore", "")
      yield* write(root, ".eslintignore", "src/platform/**\n")
      for (const folder of ["node_modules/dep", "apps/web/node_modules/dep", "wt/src"]) {
        yield* write(root, `${folder}/index.js`, "export const other = () => 1\n")
      }
      const before = yield* git(root, ["status", "--porcelain", "--untracked-files=all"])
      const functions = yield* cyclomaticAndNpath(root, ["wt"])
      expect([...new Set(functions.map(({ file }) => file))].sort()).toEqual(["src/billing/index.ts", "src/platform/index.ts"])
      expect(yield* git(root, ["status", "--porcelain", "--untracked-files=all"])).toBe(before)
    }).pipe(Effect.provide(realLayer)))
})

/** What check --complexity --format json says of each function's place and of oxlint's numbers for it. */
const decodeList = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({
  complexity: Schema.Array(Schema.Struct({
    file: Schema.String,
    line: Schema.Int,
    col: Schema.Int,
    cyclomatic: Schema.NullOr(Schema.Int),
    npath: Schema.NullOr(Schema.Int)
  })),
  unmatched: Schema.Struct({ fallowOnly: Schema.Int, oxlintOnly: Schema.Int, npathMissing: Schema.Int })
})))

/**
 * The share of fallow's functions that have oxlint's cyclomatic count, and its NPath. It prints every function only
 * one engine has, so a rate that drops says where, and checks that the counts check gives are those.
 */
const joinRates = (root: string) =>
  Effect.gen(function*() {
    const { stdout } = yield* check(root, ["--complexity", "--format", "json"], { bin: `${packageDir}/dist/main.js` })
    const { complexity, unmatched } = yield* decodeList(stdout)
    const listed = new Set(complexity.map(placeOf))
    const fallowOnly = complexity.filter(({ cyclomatic }) => cyclomatic === null).map(placeOf)
    const withoutNpath = complexity.filter(({ npath }) => npath === null).map(placeOf)
    const oxlintOnly = (yield* cyclomaticAndNpath(root, [])).map(placeOf).filter((place) => !listed.has(place))
    yield* Console.log([
      `${complexity.length - fallowOnly.length} of ${complexity.length} functions matched in ${root}`,
      ...fallowOnly.map((place) => `  fallow only: ${place}`),
      ...withoutNpath.filter((place) => !fallowOnly.includes(place)).map((place) => `  without npath: ${place}`),
      ...oxlintOnly.map((place) => `  oxlint only: ${place}`)
    ].join("\n"))
    expect(unmatched).toEqual({
      fallowOnly: fallowOnly.length,
      oxlintOnly: oxlintOnly.length,
      npathMissing: withoutNpath.length - fallowOnly.length
    })
    const rate = (missing: ReadonlyArray<string>) => (complexity.length - missing.length) / complexity.length
    return { cyclomatic: rate(fallowOnly), npath: rate(withoutNpath) }
  })

/**
 * oxlint's numbers can stand beside fallow's only if both engines say a function starts at the same place. Both run
 * for real here, on this package and on a rendered template.
 */
describe("fallow and oxlint place a function at the same line and column", () => {
  it.live("in this package, for at least 99% of fallow's functions", () =>
    Effect.gen(function*() {
      const rates = yield* joinRates(packageDir)
      expect(rates.cyclomatic).toBeGreaterThanOrEqual(0.99)
      expect(rates.npath).toBeGreaterThanOrEqual(0.99)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.live("in a project rendered from the template, for at least 99% of fallow's functions", () =>
    Effect.gen(function*() {
      const rates = yield* joinRates(yield* renderSkeleton())
      expect(rates.cyclomatic).toBeGreaterThanOrEqual(0.99)
      expect(rates.npath).toBeGreaterThanOrEqual(0.99)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})
