import { describe, expect, it } from "@effect/vitest"
import { Console, Effect, FileSystem, Schema } from "effect"
import { Process } from "../../platform/index.ts"
import { check, packageDir, realLayer, renderSkeleton } from "../../../test/support/index.ts"
import { ignorePath, Output, resolveCommand } from "./index.ts"

/**
 * oxlint's numbers can stand beside fallow's only if both engines say a function starts at the same place. Both run
 * for real here, on this package and on a rendered template.
 */

/** The functions as check --complexity --format json lists them, with the fields that place one. */
const decodeFunctions = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({
  complexity: Schema.Array(Schema.Struct({ file: Schema.String, name: Schema.String, line: Schema.Int, col: Schema.Int }))
})))

const decodeDiagnostics = Schema.decodeUnknownEffect(Schema.fromJsonString(Output))

/** oxlint's own cyclomatic count and the NPath of every function, and no other rule. */
const config = JSON.stringify({
  plugins: [],
  categories: { correctness: "off" },
  jsPlugins: [{ name: "standard", specifier: `${packageDir}/oxlint/plugins/standard/index.js` }],
  rules: { complexity: ["error", { max: 0 }], "standard/npath": "error" }
})

/** Where each of the two rules reports a function in the project at root. */
const oxlintPlaces = (root: string) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const process = yield* Process
    const file = `${yield* fs.makeTempDirectoryScoped({ prefix: "standard-join-" })}/oxlint.json`
    yield* fs.writeFileString(file, config)
    const { cmd, prefix } = resolveCommand()
    const { stdout } = yield* process.run(cmd, [...prefix, "-c", file, "-f", "json", "--ignore-path", ignorePath], root)
    const { diagnostics } = yield* decodeDiagnostics(stdout)
    const placesOf = (rule: string) =>
      new Set(diagnostics.flatMap(({ code, filename, labels }) =>
        code === rule ? labels.map(({ span }) => `${filename}:${span.line}:${span.column}`) : []
      ))
    return { complexity: placesOf("eslint(complexity)"), npath: placesOf("standard(npath)") }
  })

/**
 * The share of fallow's functions that each rule reports at the same place. It prints the counts and every place only
 * one engine has, so a rate that drops says where.
 */
const joinRates = (root: string) =>
  Effect.gen(function*() {
    const { stdout } = yield* check(root, ["--complexity", "--format", "json"], { bin: `${packageDir}/dist/main.js` })
    const places = (yield* decodeFunctions(stdout)).complexity.map(({ col, file, line }) => `${file}:${line}:${col}`)
    const listed = new Set(places)
    const { complexity, npath } = yield* oxlintPlaces(root)
    const rate = (rule: string, found: ReadonlySet<string>) => {
      const missing = places.filter((place) => !found.has(place))
      const extra = [...found].filter((place) => !listed.has(place))
      return Console.log([
        `${rule}: ${places.length - missing.length} of ${places.length} functions matched in ${root}`,
        ...missing.map((place) => `  fallow only: ${place}`),
        ...extra.map((place) => `  oxlint only: ${place}`)
      ].join("\n")).pipe(Effect.as((places.length - missing.length) / places.length))
    }
    return { complexity: yield* rate("complexity", complexity), npath: yield* rate("npath", npath) }
  })

describe("fallow and oxlint place a function at the same line and column", () => {
  it.live("in this package, for at least 99% of fallow's functions", () =>
    Effect.gen(function*() {
      const rates = yield* joinRates(packageDir)
      expect(rates.complexity).toBeGreaterThanOrEqual(0.99)
      expect(rates.npath).toBeGreaterThanOrEqual(0.99)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.live("in a project rendered from the template, for at least 99% of fallow's functions", () =>
    Effect.gen(function*() {
      const rates = yield* joinRates(yield* renderSkeleton())
      expect(rates.complexity).toBeGreaterThanOrEqual(0.99)
      expect(rates.npath).toBeGreaterThanOrEqual(0.99)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})
