import { readFileSync } from "node:fs"
import { describe, expect, it } from "@effect/vitest"
import { Effect, FileSystem, Schema } from "effect"
import { Process } from "../../platform/index.ts"
import { fixturesDir, realLayer, write } from "../../../test/support/index.ts"
import { Output, resolveCommand } from "./index.ts"

/**
 * The standard/npath rule in real oxlint, on fixtures/npath. Its files mark each function with its NPath, in a comment
 * that ends where the function starts; the numbers come from the rule's definition, never from its output. How the rule
 * names functions is in names.real.test.ts.
 */
const folder = `${fixturesDir}/npath`

const decodeOutput = Schema.decodeUnknownEffect(Schema.fromJsonString(Output))

/** What oxlint reports on the fixtures with one of their configs: each diagnostic's rule, place and message. */
const lint = (config: string) =>
  Effect.gen(function*() {
    const process = yield* Process
    const { cmd, prefix } = resolveCommand()
    const { stdout } = yield* process.run(cmd, [...prefix, "-c", config, "-f", "json"], folder)
    const { diagnostics } = yield* decodeOutput(stdout)
    return diagnostics.flatMap(({ code, filename, labels, message }) =>
      labels.map(({ span }) => ({ code, at: `${filename}:${span.line}:${span.column}`, message }))
    )
  }).pipe(Effect.provide(realLayer), Effect.runPromise)

/** The names of the marked functions that have none right after their mark, in the order they come in. */
const NAMES = [
  "expression",
  "arrow",
  "concise",
  "asyncConcise",
  "destructured",
  "callback › xs.map callback",
  "leftOperand › logical",
  "members.method",
  "members.value",
  "members.value",
  "members.property",
  "Box.arrowField",
  "Box.constructor",
  "Box.method",
  "Box.stat",
  "Box.#hidden",
  "Box.value",
  "Box.value",
  "Box.overloaded",
  "Local.method",
  "default"
].values()

/** Each function the fixtures mark: its place, the rest of its line, its NPath and its name. */
const marked = ["examples.ts", "constructs.ts", "functions.ts"].flatMap((file) =>
  readFileSync(`${folder}/${file}`, "utf8").split("\n").flatMap((text, line) =>
    [...text.matchAll(/\/\* (\d+) \*\/ /gu)].map((mark) => {
      const start = mark.index + mark[0].length
      const code = text.slice(start)
      const name = /^(?:async )?function\*? (\w+)/u.exec(code)?.[1] ?? NAMES.next().value
      return { at: `${file}:${line + 1}:${start + 1}`, code, npath: mark[1], name }
    })
  )
)

const [alone, withComplexity] = await Promise.all([lint("oxlint.json"), lint("oxlint-complexity.json")])

/** Where a rule reports when oxlint's complexity rule runs beside npath. */
const placesOf = (rule: string) => withComplexity.flatMap(({ at, code }) => (code === rule ? [at] : []))

describe("standard/npath", () => {
  const messages = new Map(alone.map(({ at, message }) => [at, message]))
  for (const { at, code, name, npath } of marked) {
    it(`${at} ${code} → npath ${npath} ${name}`, () => {
      expect(messages.get(at)).toBe(`npath ${npath} ${name}`)
    })
  }

  it("reports each marked function once, and nothing else", () => {
    expect(alone.map(({ at }) => at).sort()).toEqual(marked.map(({ at }) => at).sort())
  })

  it("reports a function where oxlint's own complexity rule does, so their numbers can be joined", () => {
    const complexity = new Set(placesOf("eslint(complexity)"))
    const npath = placesOf("standard(npath)")
    expect(npath).toHaveLength(marked.length)
    expect(npath.filter((at) => !complexity.has(at))).toEqual([])
  })

  it.effect("reads naturally in the output oxlint prints for people", () =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const process = yield* Process
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "standard-npath-" })
      yield* write(root, "decode.js", [
        "export function decode(text) {",
        "  return Effect.suspend(() => text === \"\" ? 1 : 2)",
        "}",
        ""
      ].join("\n"))
      const { cmd, prefix } = resolveCommand()
      // The format is named, and colour is never forced, so that neither follows the shell the tests run in.
      const args = ["-u", "FORCE_COLOR", ...prefix, "-c", `${folder}/oxlint.json`, "-f", "default", "decode.js"]
      const { stdout } = yield* process.run(cmd, args, root)
      expect(stdout.split("\n")).toContain("  ! standard(npath): npath 2 decode › Effect.suspend callback")
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})
