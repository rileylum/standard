import { readFileSync } from "node:fs"
import { describe, expect, it } from "@effect/vitest"
import { Effect, FileSystem, Ref, Schema } from "effect"
import { Process } from "../../platform/index.ts"
import { fixturesDir, realLayer, write } from "../../../test/support/index.ts"
import { cyclomaticAndNpath, Output, resolveCommand } from "./index.ts"

/**
 * The standard/npath rule in real oxlint, on fixtures/npath. Its files mark each function with its NPath, in a comment
 * that ends where the function starts; the numbers come from the rule's definition, never from its output. The last
 * tests are of what the rule costs, on files made to be costly. How it names functions is in names.real.test.ts.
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

/** A new folder with this one file. */
const folderWith = (file: string, text: string) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "standard-npath-" })
    yield* write(root, file, text)
    return root
  })

/** So many copies of a text, as a list. */
const times = (count: number, item: string) => Array.from({ length: count }, () => item).join(",")

/**
 * Files of 100 to 200 KB, and how many functions each has. Were a name any length, or what functions share worked out
 * for each of them, oxlint would take many seconds for one of these, or run out of memory, and then no function in the
 * project has its numbers.
 */
const COSTLY: ReadonlyArray<readonly [what: string, functions: number, text: string]> = [
  [
    "6 000 functions in one with a key of 100 000 characters",
    6001,
    `export const t = { "${"k".repeat(100_000)}": () => [${times(6000, "() => 1")}] }`
  ],
  ["10 000 functions passed to one with a name of 100 000 characters", 10_000, `${"f".repeat(100_000)}(${times(10_000, "()=>1")})`],
  ["24 000 functions passed to one call", 24_000, `f(${times(24_000, "()=>1")})`],
  ["20 000 methods of an object assigned to a.a.a…, 2 400 names long", 20_000, `${"a.".repeat(2400)}b = {${times(20_000, "m(){}")}}`]
]

/** Prints, as a Node process ends, how long its main thread ran, in ms of CPU time (Node 23.9 or later). */
const PRINT_CPU_TIME = `process.on("exit", () => {
  const { system, user } = process.threadCpuUsage()
  console.error("main thread: " + (user + system) / 1000 + " ms")
})`

/**
 * The reading of a project with this one file, and how long oxlint's main thread, which runs the plugins, ran for it.
 * oxlint is started by env, which sets the variables that come first.
 */
const timed = (text: string) =>
  Effect.gen(function*() {
    const process = yield* Process
    const printed = yield* Ref.make("")
    const option = `NODE_OPTIONS=--import=data:text/javascript,${encodeURIComponent(PRINT_CPU_TIME)}`
    const functions = yield* cyclomaticAndNpath(yield* folderWith("costly.ts", `${text}\n`), []).pipe(
      Effect.provideService(Process, Process.of({
        ...process,
        run: (cmd, args, cwd) => process.run(cmd, [option, ...args], cwd).pipe(Effect.tap(({ stderr }) => Ref.set(printed, stderr)))
      }))
    )
    const [, took] = /^main thread: ([\d.]+) ms$/mu.exec(yield* Ref.get(printed)) ?? []
    return { functions, took: Number(took) }
  }).pipe(Effect.scoped, Effect.provide(realLayer))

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
      const process = yield* Process
      const root = yield* folderWith("decode.js", [
        "export function decode(text) {",
        "  return Effect.suspend(() => text === \"\" ? 1 : 2)",
        "}",
        ""
      ].join("\n"))
      const { cmd, prefix } = resolveCommand()
      // The format is named, and colour is never forced, so that neither follows the shell the tests run in. CI=true
      // (GitHub Actions) also turns colour and the unicode theme on, so it is unset too.
      const args = ["-u", "FORCE_COLOR", "-u", "CI", ...prefix, "-c", `${folder}/oxlint.json`, "-f", "default", "decode.js"]
      const { stdout } = yield* process.run(cmd, args, root)
      expect(stdout.split("\n")).toContain("  ! standard(npath): npath 2 decode › Effect.suspend callback")
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  for (const [what, count, text] of COSTLY) {
    it.effect(`${what} are named in under 1 000 ms of CPU, and have their numbers`, () =>
      Effect.gen(function*() {
        const { functions, took } = yield* timed(text)
        expect(functions.filter(({ name, npath }) => name !== null && npath !== null)).toHaveLength(count)
        expect(Math.max(...functions.map(({ name }) => name?.length ?? 0))).toBeLessThanOrEqual(300)
        expect(took).toBeLessThan(1000)
      }))
  }
})
