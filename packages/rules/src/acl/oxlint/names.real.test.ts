import { describe, expect, it } from "@effect/vitest"
import { Effect, FileSystem } from "effect"
import { placeOf } from "../../findings/index.ts"
import { Process } from "../../platform/index.ts"
import { fixturesDir, realLayer, write } from "../../../test/support/index.ts"
import { cyclomaticAndNpath, resolveCommand } from "./index.ts"

/**
 * The names the standard/npath rule gives in real oxlint, read as check --complexity reads them. The files below mark
 * each function with its name, in a comment that ends where the function starts. The names come from the rules in
 * docs/complexity.md, never from what the rule gave.
 */

/** The lines of each file of a project. */
type Project = Readonly<Record<string, ReadonlyArray<string>>>

/** A project for each rule, under what the rule says. */
const RULES = {
  "a function has its own name, or the name of the variable it is the value of": {
    "own.ts": [
      "/* decl */ function decl() {}",
      "const walk = /* walk */ () => Effect.gen(/* walk › Effect.gen callback */ function*() {",
      "  yield* step",
      "})",
      "let later = /* later */ function() {}",
      "const outer = /* inner */ function inner() {}",
      "const asserted = (/* asserted */ () => 1) as Fn"
    ]
  },
  "the first function deeper in the value of a variable or a key has its name too, but not after an object's property": {
    "values.ts": [
      "const arg = [1].map(/* arg */ function() {",
      "  return xs.map(/* arg › xs.map callback */ () => 1)",
      "})",
      "const two = pair(/* two */ () => 1, /* <module> › pair callback #2 */ () => 2)",
      "const late = [{ a: 1 }].map(/* <module> › .map callback */ () => 1)",
      "use({ kept: memo(/* kept */ () => 1), [\"lit\"]: memo(/* [\"lit\"] */ () => 1) })",
      "use({ asserted: (/* asserted */ () => 1) as Fn, [key]: memo(/* <module> › memo callback */ () => 1) })",
      "class Cache { held = memo(/* held */ () => 1); accessor auto = memo(/* auto */ () => 1) }",
      "class Traced { @logged(/* m */ () => 1) m/* Traced.m */ () {} }"
    ]
  },
  "a value with no function in it gives its name to nothing that comes after": {
    "after.ts": [
      "const none = 1",
      ";[1].map(/* <module> › .map callback */ () => 1)",
      "class Field { none = 1 }",
      "use(/* <module> › use callback */ () => 1)",
      "class Accessor { accessor none = 1 }",
      "use(/* <module> › use callback */ () => 1)",
      "declare class Signature { none(): void }",
      "use(/* <module> › use callback */ () => 1)"
    ]
  },
  "a member has its class or object in front": {
    "members.ts": [
      "class Invoice {",
      "  constructor/* Invoice.constructor */ () {}",
      "  m/* Invoice.m */ () {}",
      "  static make/* Invoice.make */ () {}",
      "  get total/* Invoice.total */ () { return 1 }",
      "  #hidden/* Invoice.#hidden */ () {}",
      "  field = /* Invoice.field */ () => 1",
      "  accessor auto = /* Invoice.auto */ () => 1",
      "}",
      "class A { m/* A.m */ () {} }",
      "class B { m/* B.m */ () {} }",
      "const port = { read/* port.read */ () {}, write: /* port.write */ () => 1, key: /* port.own */ function own() {} }",
      "const held = class { m/* held.m */ () {} }",
      "const outside = { inside: { m/* inside.m */ () {} } }",
      "state.port = { read/* state.port.read */ () {} }",
      "Git.of({ mergeBase: /* <object>.mergeBase */ () => xs.map(/* <object>.mergeBase › xs.map callback */ () => 1) })",
      "make(class { m/* <class>.m */ () {} })"
    ]
  },
  "a key is the text of an identifier or a string, and anything else as the source has it": {
    "keys.ts": [
      "class K { get [Symbol.iterator]/* K.[Symbol.iterator] */ () { return 1 } }",
      "const o = {",
      "  \"two words\": /* o.two words */ () => 1,",
      "  \"\": /* o.\"\" */ () => 1,",
      "  0x10: /* o.0x10 */ () => 1,",
      "  1_0n: /* o.1_0n */ () => 1,",
      "  [\"lit\"]: /* o.[\"lit\"] */ () => 1,",
      "  [key]: { m/* [key].m */ () {} }",
      "}"
    ]
  },
  "any other function has a path: the function around it, then what it is there": {
    "paths.ts": [
      "/* decode */ function decode() {",
      "  return Effect.suspend(/* decode › Effect.suspend callback */ () => 1)",
      "}",
      "const f = /* f */ (xs) =>",
      "  xs.map(/* f › xs.map callback */ (a) =>",
      "    ys.filter(/* f › xs.map callback › ys.filter callback */ (b) => a + b))",
      ";[1].map(/* <module> › .map callback */ (x) => x)",
      "const list = /* list */ () => Effect.gen(/* list › Effect.gen callback */ function*() {",
      "  yield* Effect.mapError(run, /* list › Effect.gen callback › Effect.mapError callback */ () => 1)",
      "})",
      "class Port { run/* Port.run */ () { return /* Port.run › return */ () => 1 } }"
    ]
  },
  "a callback says what it is passed to, in full when that is names alone": {
    "callees.ts": [
      "a.b.c(/* <module> › a.b.c callback */ () => 1)",
      "a?.b(/* <module> › a.b callback */ () => 1)",
      ";(a as Fn).b!.c(/* <module> › a.b.c callback */ () => 1)",
      "a().b.c(/* <module> › .c callback */ () => 1)",
      "a[b](/* <module> › […] callback */ () => 1)",
      "a.b()(/* <module> › a.b() callback */ () => 1)",
      "new Promise(/* <module> › new Promise callback */ () => 1)",
      ";(a || b)(/* <module> › <LogicalExpression> callback */ () => 1)",
      "class C extends D {",
      "  #n",
      "  m/* C.m */ () { super.m(/* C.m › super.m callback */ () => 1) || this.#n(/* C.m › this.#n callback */ () => 1) }",
      "}"
    ]
  },
  "a callback says which argument it is when the call takes more than one function": {
    "arguments.ts": [
      "/* f */ function f() {",
      "  run(/* f › run callback #1 */ () => 1, /* f › run callback #2 */ () => 2)",
      "  run(1, /* f › run callback */ () => 1)",
      "  run(1, /* f › run callback #2 */ () => 1, named, /* f › run callback #4 */ function() {})",
      "}",
      "foo(\"s\", /* foo(\"s\") */ () => 1, /* foo(\"s\") */ () => 2)"
    ]
  },
  "a function passed to a call with a title has both as its name": {
    "titles.ts": [
      "it.effect(\"a title longer than forty characters, cut\", /* it.effect(\"a title longer than forty characters, cu...\") */ () => 1)",
      "it(`plain`, /* it(\"plain\") */ () => xs.map(/* it(\"plain\") › xs.map callback */ () => 1))",
      "it(`not ${plain}`, /* <module> › it callback */ () => 1)",
      "suite().skip(\"adds\", /* skip(\"adds\") */ () => 1)",
      "it.each(rows)(\"adds\", /* <module> › it.each() callback */ () => 1)",
      "new Suite(\"adds\", /* <module> › new Suite callback */ () => 1)"
    ]
  },
  "a function that isn't a callback says what it is where it stands": {
    "roles.ts": [
      "(/* <module> › iife */ () => 1)(\"not a title\")",
      "use([/* <module> › array element */ () => 1])",
      "/* f */ function f(a = /* f › default */ () => 1) { return /* f › return */ () => 1 }",
      "const g = /* g */ () => /* g › arrow body */ () => 1",
      "use(a ? /* <module> › conditional */ () => 1 : 2)",
      "use(a ?? (/* <module> › logical */ () => 1))",
      "exports.run = /* <module> › exports.run = */ () => 1",
      "table[key] = /* <module> › <target> = */ () => 1",
      "const { h } = /* <module> › destructured init */ () => 1",
      "const { i = /* <module> › default */ () => 1 } = options",
      "use(!(/* <module> › UnaryExpression */ () => 1))",
      "use({ [/* <module> › Property */ () => 1]: 1 })"
    ]
  },
  "the default export is default, unless it has a name of its own": {
    "default-arrow.ts": ["export default /* default */ () => 1"],
    "default-function.ts": ["export default /* default */ function() {}"],
    "default-named.ts": ["export default /* run */ function run() {}"],
    "default-object.ts": ["export default { setup/* default.setup */ () {} }"],
    "default-class.ts": ["export default class { m/* default.m */ () {} }"],
    "default-asserted.ts": ["export default (/* <module> › default export */ () => 1) as Fn"]
  }
} satisfies Record<string, Project>

/** A column as oxlint counts it: in bytes, from 1. */
const columnAfter = (text: string): number => Buffer.byteLength(text) + 1

/** The names the project's comments give, by where the function after each starts. */
const marksIn = (project: Project) =>
  Object.fromEntries(Object.entries(project).flatMap(([file, lines]) =>
    lines.flatMap((text, index) =>
      [...text.matchAll(/\/\* (.+?) \*\/ /gu)].map((mark) => {
        const col = columnAfter(text.slice(0, mark.index + mark[0].length))
        return [placeOf({ file, line: index + 1, col }), mark[1]]
      })
    )
  ))

/** The names the rule gives the project's functions, by where each starts. */
const namesIn = (project: Project) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "standard-names-" })
    yield* Effect.forEach(Object.entries(project), ([file, lines]) => write(root, file, `${lines.join("\n")}\n`))
    const functions = yield* cyclomaticAndNpath(root, [])
    // What has no name is no function: oxlint's complexity rule also reports the value of a class's field.
    return Object.fromEntries(functions.flatMap((one) => (one.name === null ? [] : [[placeOf(one), one.name]])))
  }).pipe(Effect.scoped, Effect.provide(realLayer))

describe("the names the standard/npath rule gives", () => {
  for (const [rule, project] of Object.entries(RULES)) {
    it.effect(rule, () =>
      Effect.gen(function*() {
        expect(yield* namesIn(project)).toEqual(marksIn(project))
      }))
  }

  it.effect("lines added above every function change no name", () =>
    Effect.gen(function*() {
      const files = Object.values(RULES).flatMap((project) => Object.entries(project))
      const moved = Object.fromEntries(files.map(([file, lines]) => [file, lines.flatMap((line) => ["// added", line])]))
      expect(yield* namesIn(moved)).toEqual(marksIn(moved))
    }))

  it.effect("a title is in the name as it is, up to 40 characters, but for backticks and quotes", () =>
    Effect.gen(function*() {
      const titles: ReadonlyArray<readonly [source: string, name: string]> = [
        ["\"ünï 日本 😀\"", "it(\"ünï 日本 😀\")"],
        ["'says \"hi\"'", String.raw`it("says \"hi\"")`],
        ["\"`ticks`\"", "it(\" ticks \")"],
        [String.raw`"two\nlines"`, "it(\"two\nlines\")"],
        ["\"{{npath}} {{name}} $& › /\"", "it(\"{{npath}} {{name}} $& › /\")"],
        [`"${"😀".repeat(40)}"`, `it("${"😀".repeat(40)}")`],
        [`"${"😀".repeat(41)}"`, `it("${"😀".repeat(40)}...")`],
        [`"${"x".repeat(39)} y"`, `it("${"x".repeat(39)}...")`],
        // Half a character, which oxlint's JSON can't hold: the other functions of the file would lose their names.
        [String.raw`"half \ud83d"`, "it(\"half \uFFFD\")"]
      ]
      const expected = titles.map(([source, name], index) => [
        placeOf({ file: "titles.ts", line: index + 1, col: columnAfter(`it(${source}, `) }),
        name
      ])
      expect(yield* namesIn({ "titles.ts": titles.map(([source]) => `it(${source}, () => 1)`) })).toEqual(Object.fromEntries(expected))
    }))

  it.effect("a file that another plugin's error cut short gives no name to the next file", () =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const process = yield* Process
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "standard-names-" })
      yield* write(root, "a.js", "const left = import.meta\n")
      yield* write(root, "b.js", "[1].map(() => 1)\n")
      const rule = "{ create: () => ({ MetaProperty() { throw new Error(\"stopped\") } }) }"
      yield* write(root, "stops.js", `export default { meta: { name: "stops" }, rules: { stops: ${rule} } }\n`)
      yield* write(root, "oxlint.json", JSON.stringify({
        extends: [`${fixturesDir}/npath/oxlint.json`],
        jsPlugins: ["./stops.js"],
        rules: { "stops/stops": "warn" }
      }))
      const { cmd, prefix } = resolveCommand()
      // One thread, so that b.js comes after a.js.
      const args = [...prefix, "-c", "oxlint.json", "-f", "json", "--threads=1", "a.js", "b.js"]
      const { stdout } = yield* process.run(cmd, args, root)
      expect(stdout).toContain("Error: stopped")
      expect(stdout).toContain("npath 1 <module> › .map callback")
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})
