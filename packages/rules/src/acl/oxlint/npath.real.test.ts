import { readFileSync } from "node:fs"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Process } from "../../platform/index.ts"
import { fixturesDir, realLayer } from "../../../test/support/index.ts"
import { Output, resolveCommand } from "./index.ts"

/**
 * The standard/npath rule in real oxlint, on fixtures/npath. Its files mark each function with its NPath, in a comment
 * that ends where the function starts; the numbers come from the rule's definition, never from its output.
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

/** Each function the fixtures mark: its place, the rest of its line, and its NPath. */
const marked = ["examples.ts", "constructs.ts", "functions.ts"].flatMap((file) =>
  readFileSync(`${folder}/${file}`, "utf8").split("\n").flatMap((text, line) =>
    [...text.matchAll(/\/\* (\d+) \*\/ /gu)].map((mark) => {
      const start = mark.index + mark[0].length
      return { at: `${file}:${line + 1}:${start + 1}`, code: text.slice(start), npath: mark[1] }
    })
  )
)

const [alone, withComplexity] = await Promise.all([lint("oxlint.json"), lint("oxlint-complexity.json")])

/** Where a rule reports when oxlint's complexity rule runs beside npath. */
const placesOf = (rule: string) => withComplexity.flatMap(({ at, code }) => (code === rule ? [at] : []))

describe("standard/npath", () => {
  const messages = new Map(alone.map(({ at, message }) => [at, message]))
  for (const { at, code, npath } of marked) {
    it(`${at} ${code} → npath ${npath}`, () => {
      expect(messages.get(at)).toBe(`npath ${npath}`)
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
})
