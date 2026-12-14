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
      "const asserted = (/* asserted */ () => 1) as Fn",
      "const satisfying = ((/* satisfying */ () => 1) satisfies Fn)!"
    ]
  },
  "the first argument of a call has the name of the variable or the member that the call is the value of": {
    "values.ts": [
      "const memoized = memo(/* memoized */ () => 1)",
      "const load = Effect.fnUntraced(/* load */ function*() {})",
      "const traced = Effect.fn(\"traced\")(/* traced */ function*() {})",
      "const arg = [1].map(/* arg */ function() {",
      "  return xs.map(/* arg › xs.map callback */ () => 1)",
      "})",
      "const late = [{ a: 1 }].map(/* late */ () => 1)",
      "const either = (a ?? b).map(/* either */ () => 1)",
      "const settled = (await a).b.map(/* settled */ () => 1)",
      "const made = (await load())(/* made */ () => 1)",
      "const asserted = memo((/* asserted */ () => 1) as Fn)!",
      "const two = pair(/* two */ () => 1, /* <module> › pair callback #2 */ () => 2)",
      "const outer = { read: memo(/* inner */ function inner() {}) }",
      "class Cache { held = memo(/* Cache.held */ () => 1); accessor auto = memo(/* Cache.auto */ () => 1) }",
      "const port = { read: memo(/* port.read */ () => 1), [\"lit\"]: memo(/* port.[\"lit\"] */ () => 1) }",
      "use({ kept: memo(/* <module> › <object>.kept */ () => 1) })"
    ]
  },
  "a function anywhere else in the value of a variable or a member has nothing of its name": {
    "deeper.ts": [
      "const first = lines.find(/* <module> › lines.find callback */ () => 1)?.slice(1)",
      "const job = request.pipe(Effect.map(/* <module> › Effect.map callback */ () => 1))",
      "const second = pair(1, /* <module> › pair callback */ () => 1)",
      "const made = new Promise(/* <module> › new Promise callback */ () => 1)",
      "const either = a ?? memo(/* <module> › memo callback */ () => 1)",
      "const result = (/* <module> › iife */ () => 1)()",
      "const { taken } = memo(/* <module> › memo callback */ () => 1)",
      "const port = { job: request.pipe(Effect.map(/* <module> › Effect.map callback */ () => 1)) }",
      "class Cache { job = request.pipe(Effect.map(/* <module> › Effect.map callback */ () => 1)) }",
      "class Traced { @logged(/* <module> › logged callback */ () => 1) m/* Traced.m */ () {} }",
      "use({ [memo(/* <module> › memo callback */ () => 1)]: 1 })"
    ]
  },
  "a method of what another call gives doesn't pass the name on": {
    "chains.ts": [
      "const kept = xs.map(/* <module> › xs.map callback */ () => 1).filter(/* <module> › .filter callback */ () => 1)",
      "const keys = (Object.keys(xs) as Keys)!.map(/* <module> › .map callback */ () => 1)",
      "const rows = load()?.pages[0].rows.map(/* <module> › .map callback */ () => 1)",
      "const app = new Router().use(/* <module> › .use callback */ () => 1)",
      "const page = import(\"./a.ts\").then(/* <module> › .then callback */ () => 1)",
      "const traced = tracer().fn(\"traced\")(/* <module> › .fn() callback */ () => 1)",
      "const port = { kept: load().filter(/* <module> › .filter callback */ () => 1) }",
      "class Cache { kept = load().filter(/* <module> › .filter callback */ () => 1) }",
      "/* f */ async function f() { const kept = (await load()).filter(/* f › .filter callback */ () => 1) }",
      "/* g */ function* g() { const kept = (yield* load()).filter(/* g › .filter callback */ () => 1) }",
      "/* h */ function* h() { const kept = (yield).filter(/* kept */ () => 1) }"
    ]
  },
  "a function that comes after another in the value doesn't have the name either": {
    "seconds.ts": [
      "const both = memo(/* <module> › memo callback */ () => 1)(/* <module> › memo() callback */ () => 1)",
      "const sorted = [...xs.map(/* <module> › xs.map callback */ () => 1)].sort(/* <module> › .sort callback */ () => 1)",
      "const some = (xs.map(/* <module> › xs.map callback */ () => 1) ?? []).filter(/* <module> › .filter callback */ () => 1)",
      "const bound = /* <module> › MemberExpression */ function() {}.bind(/* <module> › .bind callback */ () => 1)"
    ]
  },
  "a value with no function in it gives its name to nothing that comes after": {
    "after.ts": [
      "const none = 1; [1].map(/* <module> › .map callback */ () => 1)",
      "class Field { none = 1 }; use(/* <module> › use callback */ () => 1)",
      "class Accessor { accessor none = 1 }; use(/* <module> › use callback */ () => 1)",
      "declare class Signature { none(): void }; use(/* <module> › use callback */ () => 1)"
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
      "state.port = { read/* state.port.read */ () {} }"
    ]
  },
  "a type on a member's value, or on its object, changes no name": {
    "typed.ts": [
      "const billing = { read: (/* billing.read */ () => run(/* billing.read › run callback */ () => 1)) satisfies Reader }",
      "const orders = { read: (/* orders.read */ () => run(/* orders.read › run callback */ () => 1)) as Reader }",
      "const refunds = { read: (/* refunds.read */ () => run(/* refunds.read › run callback */ () => 1))! } satisfies Port",
      "class Typed { a = (/* Typed.a */ () => 1) as Fn; accessor b = ((/* Typed.b */ () => 1) satisfies Fn)! }"
    ]
  },
  "a member of an object or a class without a name has the path of the function around it": {
    "anonymous.ts": [
      "Git.of({",
      "  mergeBase: /* <module> › <object>.mergeBase */ () => xs.map(/* <module> › <object>.mergeBase › xs.map callback */ () => 1),",
      "  own: /* <module> › <object>.own */ function own() {}",
      "})",
      "/* collect */ function collect(scope) {",
      "  return Option.match(scope, { onNone: /* collect › <object>.onNone */ () => 0, onSome: /* collect › <object>.onSome */ () => 1 })",
      "}",
      "/* layer */ function layer() {",
      "  return Effect.gen(/* layer › Effect.gen callback */ function*() {",
      "    return Git.of({ read/* layer › Effect.gen callback › <object>.read */ () {} })",
      "  })",
      "}",
      "const mixin = /* mixin */ (Base) => class extends Base { m/* mixin › <class>.m */ () {} }",
      "make(class { m/* <module> › <class>.m */ () {} })"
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
      ";(a().b as Fn)(\"not a title\")(/* <module> › .b() callback */ () => 1)",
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
  "a function passed to a call with a title has both as its name, at module level or right inside another such function": {
    "titles.ts": [
      "it.effect(\"a title longer than forty characters, cut\", /* it.effect(\"a title longer than forty characters, cu...\") */ () => 1)",
      "it(`plain`, /* it(\"plain\") */ () => xs.map(/* it(\"plain\") › xs.map callback */ () => 1))",
      "it(`not ${plain}`, /* <module> › it callback */ () => 1)",
      "suite().skip(\"adds\", /* skip(\"adds\") */ () => 1)",
      "it.each(rows)(\"adds\", /* it.each()(\"adds\") */ () => 1)",
      "suite().each(rows)(\"adds\", /* each()(\"adds\") */ () => 1)",
      "a[b](rows)(\"adds\", /* <module> › […]() callback */ () => 1)",
      "new Suite(\"adds\", /* <module> › new Suite callback */ () => 1)",
      "const unsubscribe = on(\"click\", /* on(\"click\") */ () => 1)",
      "describe(\"a suite\", /* describe(\"a suite\") */ () => {",
      "  describe(\"within\", /* describe(\"within\") */ () => it(\"adds\", /* it(\"adds\") */ () => 1))",
      "})",
      "layer(Live)(\"a suite\", /* layer()(\"a suite\") */ (it) => {",
      "  it.effect(\"adds\", /* it.effect(\"adds\") */ () => Effect.gen(/* it.effect(\"adds\") › Effect.gen callback */ function*() {}))",
      "})",
      "describe.each(rows)(\"a suite\", /* describe.each()(\"a suite\") */ (row) => {",
      "  it(\"adds\", /* it(\"adds\") */ () => 1)",
      "})"
    ]
  },
  "in any other function, the call and its title are a part of the path": {
    "titled-parts.ts": [
      "/* affectedScope */ function affectedScope() {",
      "  return files.pipe(Effect.catchTag(\"GitFailed\", /* affectedScope › Effect.catchTag(\"GitFailed\") callback */ () => 1))",
      "}",
      "/* f */ function f() { on(\"a\", /* f › on(\"a\") callback #2 */ () => 1, /* f › on(\"a\") callback #3 */ () => 2) }",
      "/* g */ function g() { it.each(rows)(\"adds\", /* g › it.each()(\"adds\") callback */ () => 1) }",
      "layer(Live)(/* <module> › layer() callback */ (it) => {",
      "  it.effect(\"adds\", /* <module> › layer() callback › it.effect(\"adds\") callback */ () => 1)",
      "})",
      "describe(\"a suite\", /* describe(\"a suite\") */ () => {",
      "  rows.forEach(/* describe(\"a suite\") › rows.forEach callback */ () => {",
      "    it(\"adds\", /* describe(\"a suite\") › rows.forEach callback › it(\"adds\") callback */ () => 1)",
      "  })",
      "})"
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

/** A new folder with the project's files. */
const folderOf = (project: Project) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "standard-names-" })
    yield* Effect.forEach(Object.entries(project), ([file, lines]) => write(root, file, `${lines.join("\n")}\n`))
    return root
  })

/** The names the rule gives the project's functions, by where each starts. */
const namesIn = (project: Project) =>
  Effect.gen(function*() {
    const functions = yield* cyclomaticAndNpath(yield* folderOf(project), [])
    // What has no name is no function: oxlint's complexity rule also reports the value of a class's field.
    return Object.fromEntries(functions.flatMap((one) => (one.name === null ? [] : [[placeOf(one), one.name]])))
  }).pipe(Effect.scoped, Effect.provide(realLayer))

/** Expects the names that the project's comments give from the rule. */
const expectMarks = (project: Project) =>
  Effect.gen(function*() {
    expect(yield* namesIn(project)).toEqual(marksIn(project))
  })

/** The name of the one function in each of these lines of code, in their order. */
const nameOfEach = (lines: ReadonlyArray<string>) =>
  namesIn({ "each.ts": lines }).pipe(Effect.map((names) => {
    const byLine = new Map(Object.entries(names).map(([place, name]) => [place.split(":")[1], name]))
    return lines.map((_, index) => byLine.get(`${index + 1}`))
  }))

/** A function whose variable's value is a pipeline, with these stages before its last. */
const pipeline = (...stages: ReadonlyArray<string>) => ({
  "pipeline.ts": [
    "/* load */ function load() {",
    "  const job = request.pipe(",
    ...stages,
    "    Effect.map(/* load › Effect.map callback */ (x) => (x.ok ? x.data : []))",
    "  )",
    "  return job",
    "}"
  ]
})

/** A describe with this title around tests, another describe and a callback. */
const suite = (title: string) => ({
  "suite.test.ts": [
    `describe("${title}", /* describe("${title}") */ () => {`,
    `  rows.forEach(/* describe("${title}") › rows.forEach callback */ () => 1)`,
    "  it(\"adds\", /* it(\"adds\") */ () => xs.map(/* it(\"adds\") › xs.map callback */ () => 1))",
    "  describe(\"within\", /* describe(\"within\") */ () => { it(\"takes away\", /* it(\"takes away\") */ () => 1) })",
    "})"
  ]
})

describe("the names the standard/npath rule gives", () => {
  for (const [rule, project] of Object.entries(RULES)) {
    it.effect(rule, () => expectMarks(project))
  }

  it.effect("lines added above every function change no name", () =>
    Effect.gen(function*() {
      const files = Object.values(RULES).flatMap((project) => Object.entries(project))
      yield* expectMarks(Object.fromEntries(files.map(([file, lines]) => [file, lines.flatMap((line) => ["// added", line])])))
    }))

  it.effect("a stage added to a pipeline leaves the names of the functions that were there", () =>
    Effect.forEach([pipeline(), pipeline("    Effect.tap(/* load › Effect.tap callback */ (x) => log(x)),")], expectMarks))

  it.effect("a call added after the one that a variable is the value of gives the variable's name to no other function", () =>
    Effect.forEach([
      "xs.map(/* kept */ (x) => x.ok)",
      "xs.map(/* <module> › xs.map callback */ (x) => x.ok).filter(/* <module> › .filter callback */ (x) => x.new)"
    ], (value) => expectMarks({ "chain.ts": [`const kept = ${value}`] })))

  it.effect("a describe's new title is in its own name and the paths through it, and in no test's name", () =>
    Effect.gen(function*() {
      // Titles of the same length, so that each function stays where it was.
      const [before, after] = [yield* namesIn(suite("sums")), yield* namesIn(suite("math"))]
      expect(before).toEqual(marksIn(suite("sums")))
      expect(Object.entries(after).filter(([place, name]) => name !== before[place]).map(([, name]) => name).sort()).toEqual([
        "describe(\"math\")",
        "describe(\"math\") › rows.forEach callback"
      ])
    }))

  it.effect("a file that another plugin's error cut short gives no name to the next file", () =>
    Effect.gen(function*() {
      const process = yield* Process
      // The walk of a.js stops inside a function.
      const root = yield* folderOf({ "a.js": ["const left = () => import.meta"], "b.js": ["[1].map(() => 1)"] })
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

describe("what the names have of a file's text", () => {
  it.effect("a title is in the name as it is, up to 40 characters, but for backticks, quotes and control characters", () =>
    Effect.gen(function*() {
      const titles: ReadonlyArray<readonly [source: string, name: string]> = [
        ["\"ünï 日本 😀\"", "it(\"ünï 日本 😀\")"],
        ["'says \"hi\"'", String.raw`it("says \"hi\"")`],
        ["\"`ticks`\"", "it(\" ticks \")"],
        [String.raw`"two\nlines"`, "it(\"two lines\")"],
        // What fallow gives for the same titles: a space for each, before the title is cut.
        [String.raw`"\x1b[31mT\r\nnext"`, "it(\" [31mT  next\")"],
        [String.raw`"\x00a\x1fb\x7fc\x80d\x9fe"`, "it(\" a b c d e\")"],
        [String.raw`"${"x".repeat(39)}\x1byyy"`, `it("${"x".repeat(39)}...")`],
        // A line separator is no control character, and fallow keeps it.
        [String.raw`"a\u2028b"`, "it(\"a\u2028b\")"],
        ["\"{{npath}} {{name}} $& › /\"", "it(\"{{npath}} {{name}} $& › /\")"],
        [`"${"😀".repeat(40)}"`, `it("${"😀".repeat(40)}")`],
        [`"${"😀".repeat(41)}"`, `it("${"😀".repeat(40)}...")`],
        [`"${"x".repeat(39)} y"`, `it("${"x".repeat(39)}...")`],
        // Half a character, which oxlint's JSON can't hold: the other functions of the file would lose their names.
        [String.raw`"half \ud83d"`, "it(\"half \uFFFD\")"]
      ]
      expect(yield* nameOfEach(titles.map(([source]) => `it(${source}, () => 1)`))).toEqual(titles.map(([, name]) => name))
    }))

  it.effect("a key is cut as a title is and has no control characters either, but an identifier is whole", () =>
    Effect.gen(function*() {
      const keys: ReadonlyArray<readonly [source: string, key: string]> = [
        [`"${"k".repeat(40)}"`, "k".repeat(40)],
        [`"${"k".repeat(41)}"`, `${"k".repeat(40)}...`],
        [`["${"k".repeat(40)}"]`, `["${"k".repeat(39)}...]`],
        [`0x${"1".repeat(39)}`, `0x${"1".repeat(38)}...`],
        [String.raw`"two\nlines\x1b\x7f\x9b!"`, "two lines   !"],
        ["[\"a\u001bb\"]", "[\"a b\"]"],
        ["k".repeat(60), "k".repeat(60)],
        [`#${"k".repeat(60)}`, `#${"k".repeat(60)}`]
      ]
      expect(yield* nameOfEach(keys.map(([source]) => `;(class K { ${source} = () => 1 })`))).toEqual(keys.map(([, key]) => `K.${key}`))
      // So is the key that an object goes by.
      expect(yield* nameOfEach([`use({ "${"k".repeat(41)}": { m() {} } })`])).toEqual([`${"k".repeat(40)}....m`])
    }))

  it.effect("a name has 300 characters at most: a longer one is cut, and those it is part of with it", () =>
    Effect.gen(function*() {
      const [whole, long] = ["n".repeat(300), "n".repeat(301)]
      const cut = `${"n".repeat(297)}...`
      expect(yield* nameOfEach([
        `function ${whole}() {}`,
        `function ${long}() {}`,
        `class ${long} { m() {} }`,
        `${long}("a title", () => 1)`,
        `${long}(() => 1)`,
        // The last character that fits takes two places, and only one is left.
        `function ${"n".repeat(296)}𠮷${"n".repeat(4)}() {}`
      ])).toEqual([whole, cut, cut, cut, `<module> › ${"n".repeat(286)}...`, `${"n".repeat(296)}\uFFFD...`])

      // Of 40 callbacks inside each other, the path of the 22nd is the last that fits; those further in share the next.
      const nested = new Set(Object.values(yield* namesIn({ "nested.ts": [`${"a(() => ".repeat(40)}1${")".repeat(40)}`] })))
      const last = `<module>${" › a callback".repeat(22)}`
      expect(nested).toContain(last)
      expect(nested).toContain(`${last} › ...`)
      expect(nested.size).toBe(23)
    }))
})
