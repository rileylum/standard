import { expect, layer } from "@effect/vitest"
import { Context, Effect, FileSystem, Layer } from "effect"
import { append, git, read, realLayer, renderSkeleton, runOnce, write } from "../support/index.ts"

/**
 * The template's protocol/src/wire.test.ts, in one project rendered from a tagged clone and installed for real: each
 * test changes what the protocol exports, runs the file as a developer would, and puts the project back.
 */

class Project extends Context.Service<Project, string>()("skeleton-protocol/Project") {
  static readonly layer = Layer.effect(Project, renderSkeleton())
}

const INDEX = "protocol/src/index.ts"

const title = (name: string) => `${name} round-trips over the wire`

/** What each test of a verbose run did, by its name: ✓ passed, × failed, ↓ skipped. */
const rowsOf = (stdout: string): Readonly<Record<string, string>> =>
  Object.fromEntries(
    [...stdout.matchAll(/^ *([✓×↓]) .* > (.+?)(?: \d+ms)?$/gmu)].map(([, mark = "", name = ""]) => [name, mark] as const)
  )

/** The file's four tests of its own, which prove that an exit's tests can fail. They pass whatever the protocol exports. */
const CALIBRATED = {
  "an RPC whose errors survive the wire passes": "✓",
  "an RPC whose error union decodes one member as another fails": "✓",
  "an RPC whose error union drops a field of one member fails": "✓",
  "an RPC with two error classes of one tag fails": "✓"
}

const HELLO_PASSES = {
  [title("HelloPayload")]: "✓",
  [title("HelloSuccess")]: "✓",
  [title("Hello.exit")]: "✓",
  ...CALIBRATED
}

/** Runs wire.test.ts alone; the verbose reporter names each test when the output is piped. */
const runWire = Effect.gen(function*() {
  const run = yield* runOnce(
    "pnpm",
    ["exec", "vitest", "run", "--reporter=verbose", "protocol/src/wire.test.ts"],
    yield* Project
  )
  return { code: run.code, rows: rowsOf(run.stdout), output: `${run.stdout}${run.stderr}` }
})

/** A Schema that goes out with a field it doesn't declare, which onExcessProperty: "error" refuses when it comes in. */
const SOURCED = `import { SchemaGetter } from "effect"
const Named = Schema.Struct({ name: Schema.String })
const Sourced = Named.pipe(Schema.decodeTo(Named, {
  decode: SchemaGetter.transform(({ name }: typeof Named.Type) => ({ name })),
  encode: SchemaGetter.transform(({ name }: typeof Named.Type) => ({ name, source: "ui" }))
}))
`

/** Puts protocol/ back when the test ends. */
const restoresProtocol = Effect.gen(function*() {
  const root = yield* Project
  yield* Effect.addFinalizer(() => git(root, ["checkout", "--", "protocol"]).pipe(Effect.asVoid))
  return root
})

/** Runs wire.test.ts with source added to the end of the protocol's index.ts. */
const runWireWith = (source: string) =>
  Effect.gen(function*() {
    yield* append(yield* restoresProtocol, INDEX, source)
    return yield* runWire
  })

/** An RPC's inline error Schema gets a row, and one more as the error of the RPC's exit. */
const coversRpcError = Effect.gen(function*() {
  const run = yield* runWireWith(
    `export class FailRpcs extends RpcGroup.make(Rpc.make("Fail", { error: Schema.Struct({ code: Schema.BigInt }) })) {}
`
  )
  // Fail's payload and success are the same Void: one test.
  expect(run.rows).toEqual({
    ...HELLO_PASSES,
    [title("FailRpcs.Fail.payload")]: "✓",
    [title("FailRpcs.Fail.error")]: "✓",
    [title("FailRpcs.Fail.exit")]: "✓",
    [title("FailRpcs.Fail.exit.error")]: "✓"
  })
  expect(run.code).toBe(0)
})

/** A stream carries its error inside its success Schema, so the RPC's own error is Never and this is the only way in. */
const coversStreamError = Effect.gen(function*() {
  const run = yield* runWireWith(
    `export class WatchRpcs extends RpcGroup.make(
  Rpc.make("Watch", { success: Schema.Number, error: Schema.Struct({ at: Schema.Date }), stream: true })
) {}
`
  )
  expect(run.rows).toEqual({
    ...HELLO_PASSES,
    [title("WatchRpcs.Watch.payload")]: "✓",
    [title("WatchRpcs.Watch.success.stream")]: "✓",
    [title("WatchRpcs.Watch.success.streamError")]: "✓",
    [title("WatchRpcs.Watch.exit")]: "✓",
    [title("WatchRpcs.Watch.exit.streamError")]: "✓"
  })
  expect(run.code).toBe(0)
})

/**
 * Shadowed's own error is a number sent as a string and its middleware's is a string, so "403" from the middleware comes
 * back as the number 403, and "" as 0. Each Schema passes on its own; only in the exit, where the two are one union, does
 * it show, and the row that fails beside the exit's says which error is the one that changes.
 */
const decodesOneErrorAsAnother = Effect.gen(function*() {
  const run = yield* runWireWith(
    `import { RpcMiddleware } from "effect/rpc"
class Auth extends RpcMiddleware.Service<Auth>()("Auth", { error: Schema.String }) {}
export const Shadowed = Rpc.make("Shadowed", { error: Schema.FiniteFromString }).middleware(Auth)
`
  )
  // Shadowed's payload and success are the same Void: one test.
  expect(run.rows).toEqual({
    ...HELLO_PASSES,
    [title("Shadowed.payload")]: "✓",
    [title("Shadowed.error")]: "✓",
    [title("Shadowed.exit")]: "×",
    [title("Shadowed.exit.error")]: "✓",
    [title("Shadowed.exit.middleware.Auth")]: "×"
  })
  expect(run.output).toContain("Property falsified")
  expect(run.output).toContain("came back as 0")
  expect(run.code).toBe(1)
})

/**
 * Strict refuses a payload with a field it doesn't declare, and its payload goes out with one, so the server would refuse
 * every call. effect's default options drop such a field, so the payload's own test doesn't see it.
 */
const refusesItsOwnPayload = Effect.gen(function*() {
  const run = yield* runWireWith(
    `${SOURCED}export const Strict = Rpc.make("Strict", { payload: Sourced }).annotate(Rpc.ParseOptions, { onExcessProperty: "error" })
`
  )
  expect(run.rows).toEqual({
    ...HELLO_PASSES,
    [title("Strict.payload")]: "✓",
    [title("Strict.success")]: "✓",
    [title("Strict.payload under its parse options")]: "×",
    [title("Strict.exit")]: "✓"
  })
  expect(run.output).toMatch(/Expected no excess property\s+at \["source"\]/u)
  expect(run.code).toBe(1)
})

/**
 * Watch's clients would refuse every chunk of its stream, as Strict's server refuses its payload. effect sends the
 * elements in non-empty arrays, so the field it refuses is in the first one, at [0].
 */
const refusesItsOwnChunks = Effect.gen(function*() {
  const run = yield* runWireWith(
    `${SOURCED}export const Watch = Rpc.make("Watch", { success: Sourced, stream: true })
  .annotate(Rpc.ParseOptions, { onExcessProperty: "error" })
`
  )
  expect(run.rows).toEqual({
    ...HELLO_PASSES,
    [title("Watch.payload")]: "✓",
    [title("Watch.success.stream")]: "✓",
    [title("Watch.payload under its parse options")]: "✓",
    [title("Watch.success.stream under its parse options")]: "×",
    [title("Watch.exit")]: "✓"
  })
  expect(run.output).toMatch(/Expected no excess property\s+at \[0\]\["source"\]/u)
  expect(run.code).toBe(1)
})

/**
 * Get's own error is a union with another in it, through a suspend, so each member has a test, named by its place and
 * its identifier, here a class's tag. Slow's would fail if it left out the inner union's check, which refuses most
 * numbers. Auth's error has the tag of Get's Denied, whose code is a number sent as a string, so it comes back as that
 * one: the message shows the fields of both.
 */
const testsEachMember = Effect.gen(function*() {
  const run = yield* runWireWith(
    `import { RpcMiddleware } from "effect/rpc"
class Missing extends Schema.TaggedError<Missing>()("Missing", { id: Schema.String }) {}
class Denied extends Schema.TaggedError<Denied>()("Denied", { code: Schema.FiniteFromString }) {}
class Refused extends Schema.TaggedError<Refused>()("Denied", { code: Schema.String }) {}
class Auth extends RpcMiddleware.Service<Auth>()("Auth", { error: Refused }) {}
const Slow = Schema.Struct({ ms: Schema.Int })
const Inner = Schema.Union([Denied, Slow]).check(Schema.makeFilter((error) => !("ms" in error) || error.ms > 0))
export const Get = Rpc.make("Get", { error: Schema.Union([Missing, Schema.suspend(() => Inner)]) }).middleware(Auth)
`
  )
  // Get's payload and success are the same Void: one test.
  expect(run.rows).toEqual({
    ...HELLO_PASSES,
    [title("Get.payload")]: "✓",
    [title("Get.error")]: "✓",
    // Either way: few of an exit's values show the fault, which is why each error has a test.
    [title("Get.exit")]: expect.stringMatching(/[✓×]/u),
    [title("Get.exit.error[0] (Missing)")]: "✓",
    [title("Get.exit.error[1][0] (Denied)")]: "✓",
    [title("Get.exit.error[1][1]")]: "✓",
    [title("Get.exit.middleware.Auth")]: "×"
  })
  expect(run.output).toContain(
    `Denied({ "_tag": "Denied", "code": "" }) came back as Denied({ "_tag": "Denied", "code": 0 })`
  )
  expect(run.code).toBe(1)
})

/**
 * Fail's error is a sound oneOf union: it takes any whole number but 0, which both of its members accept. A test of one
 * member alone would try 0 and fail, so the union has one test, as a whole.
 */
const keepsOneOfWhole = Effect.gen(function*() {
  const run = yield* runWireWith(
    `const NonZero = Schema.Union([
  Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  Schema.Int.check(Schema.isLessThanOrEqualTo(0))
], { mode: "oneOf" })
export const Fail = Rpc.make("Fail", { error: NonZero })
`
  )
  // Fail's payload and success are the same Void: one test.
  expect(run.rows).toEqual({
    ...HELLO_PASSES,
    [title("Fail.payload")]: "✓",
    [title("Fail.error")]: "✓",
    [title("Fail.exit")]: "✓",
    [title("Fail.exit.error")]: "✓"
  })
  expect(run.code).toBe(0)
})

/**
 * Gone and Late have one tag, so every Late comes back as a Gone, which only instanceof can tell. The tests of a Schema
 * on its own don't look at the class: TwinUnion's passes, and so does that of Save's error. Those of an exit do.
 */
const tellsClassesApartInAnExit = Effect.gen(function*() {
  const run = yield* runWireWith(
    `class Gone extends Schema.TaggedError<Gone>()("Twin", {}) {}
class Late extends Schema.TaggedError<Late>()("Twin", {}) {}
export const TwinUnion = Schema.Union([Gone, Late])
export const Save = Rpc.make("Save", { error: Schema.Union([Gone, Late]) })
`
  )
  // Save's payload and success are the same Void: one test.
  expect(run.rows).toEqual({
    ...HELLO_PASSES,
    [title("TwinUnion")]: "✓",
    [title("Save.payload")]: "✓",
    [title("Save.error")]: "✓",
    [title("Save.exit")]: "✓",
    [title("Save.exit.error[0] (Twin)")]: "✓",
    [title("Save.exit.error[1] (Twin)")]: "×"
  })
  expect(run.output).toContain(`Twin({ "_tag": "Twin" }), an instance of Late, came back as one of another class, Gone`)
  expect(run.code).toBe(1)
})

/**
 * effect validates Text asynchronously, which its own guards and a union's equivalence can't wait for. Nothing is wrong
 * with Text, nor with MaybeNote, a union with Text in it, nor with an RPC whose error has Text: in the exit, that error
 * is in a union too.
 */
const waitsForAsyncSchemas = Effect.gen(function*() {
  const run = yield* runWireWith(
    `import { Effect, SchemaParser, SchemaTransformation } from "effect"
export const Text = Schema.declareConstructor<string>()(
  [],
  () => (u) => Effect.andThen(Effect.promise(() => Promise.resolve()), SchemaParser.decodeUnknownEffect(Schema.String)(u)),
  { toCodec: () => Schema.link<string>()(Schema.String, SchemaTransformation.passthrough<string>()) }
)
export const MaybeNote = Schema.NullOr(Schema.Struct({ text: Text }))
export const Send = Rpc.make("Send", { error: Schema.Struct({ text: Text }) })
`
  )
  // Send's payload and success are the same Void: one test.
  expect(run.rows).toEqual({
    ...HELLO_PASSES,
    [title("Text")]: "✓",
    [title("MaybeNote")]: "✓",
    [title("Send.payload")]: "✓",
    [title("Send.error")]: "✓",
    [title("Send.exit")]: "✓",
    [title("Send.exit.error")]: "✓"
  })
  expect(run.code).toBe(0)
})

/** effect can't generate a URL, and an exit is made of many Schemas: each message says which of them to annotate. */
const namesWhatToAnnotate = Effect.gen(function*() {
  const run = yield* runWireWith(
    `import { RpcMiddleware } from "effect/rpc"
const Url = Schema.declare((u: unknown): u is URL => u instanceof URL)
class Auth extends RpcMiddleware.Service<Auth>()("Auth", { error: Url }) {}
export const Guarded = Rpc.make("Guarded", { error: Schema.Struct({ code: Schema.Int }) }).middleware(Auth)
export const Moved = Rpc.make("Moved", { error: Url })
export const Watch = Rpc.make("Watch", { success: Schema.Int, error: Schema.Union([Schema.Int, Url]), stream: true })
`
  )
  // The three RPCs' payloads, and the first two's successes, are the same Void: one test.
  expect(run.rows).toEqual({
    ...HELLO_PASSES,
    [title("Guarded.payload")]: "✓",
    [title("Guarded.error")]: "✓",
    [title("Guarded.exit")]: "×",
    [title("Guarded.exit.error")]: "✓",
    [title("Guarded.exit.middleware.Auth")]: "×",
    [title("Moved.error")]: "×",
    [title("Moved.exit")]: "×",
    [title("Moved.exit.error")]: "×",
    [title("Watch.success.stream")]: "✓",
    [title("Watch.success.streamError")]: "×",
    [title("Watch.exit")]: "×",
    [title("Watch.exit.streamError[0]")]: "✓",
    [title("Watch.exit.streamError[1]")]: "×"
  })
  const toAnnotate = {
    "Guarded.exit": "the error of the RPC's middleware Auth",
    "Guarded.exit.middleware.Auth": "the error of the RPC's middleware Auth",
    "Moved.exit": "the RPC's error",
    "Moved.exit.error": "the RPC's error",
    "Watch.exit": "member [1] of the RPC's stream error",
    "Watch.exit.streamError[1]": "member [1] of the RPC's stream error"
  }
  for (const [name, part] of Object.entries(toAnnotate)) {
    expect(run.output).toContain(`${name} can't generate values for its round trip: annotate ${part} with toCodecArbitrary`)
  }
  expect(run.code).toBe(1)
})

/** effect finds no string of 12 digits by chance. The exit has values without one, so only the error's own test says so. */
const findsNoValue = Effect.gen(function*() {
  const run = yield* runWireWith(
    `import { RpcMiddleware } from "effect/rpc"
class Auth extends RpcMiddleware.Service<Auth>()("Auth", {
  error: Schema.String.check(Schema.makeFilter((s: string) => /^\\d{12}$/u.test(s)))
}) {}
export const Rare = Rpc.make("Rare").middleware(Auth)
`
  )
  expect(run.rows).toEqual({
    ...HELLO_PASSES,
    [title("Rare.payload")]: "✓",
    [title("Rare.exit")]: "✓",
    [title("Rare.exit.middleware.Auth")]: "×"
  })
  expect(run.output).toContain("Property exhausted")
  expect(run.code).toBe(1)
})

/** Shouted decodes with a ! its encode never takes off, so every generated value comes back different. */
const losesItsValue = Effect.gen(function*() {
  const root = yield* restoresProtocol
  const index = yield* read(`${root}/${INDEX}`)
  yield* write(
    root,
    INDEX,
    `import { SchemaGetter } from "effect"
${index}
export const Shouted = Schema.String.pipe(
  Schema.decodeTo(Schema.String, {
    decode: SchemaGetter.transform((s: string) => \`\${s}!\`),
    encode: SchemaGetter.transform((s: string) => s)
  })
)
`
  )
  const run = yield* runWire
  expect(run.rows).toEqual({ ...HELLO_PASSES, [title("Shouted")]: "×" })
  expect(run.code).toBe(1)
})

layer(Layer.provideMerge(Project.layer, realLayer), { timeout: "5 minutes", excludeTestServices: true })("the template's wire test", (it) => {
  it.effect("as rendered → a passing test for each of Hello's two Schemas and for its exit, and the calibration passes", () =>
    Effect.gen(function*() {
      const run = yield* runWire
      expect(run.rows).toEqual(HELLO_PASSES)
      expect(run.code).toBe(0)
    }), 120_000)

  it.effect("a newly exported Schema (a Date and a bigint) → a passing test of its own, with no list to edit", () =>
    Effect.gen(function*() {
      const run = yield* runWireWith("export const Extra = Schema.Struct({ at: Schema.Date, n: Schema.BigInt })\n")
      expect(run.rows).toEqual({ ...HELLO_PASSES, [title("Extra")]: "✓" })
      expect(run.code).toBe(0)
    }), 120_000)

  it.effect("Schemas declared inside an RPC, in a group or on its own → tests named by RPC and field, none for an absent error", () =>
    Effect.gen(function*() {
      const run = yield* runWireWith(
        `export class ExtraRpcs extends RpcGroup.make(Rpc.make("Extra", { payload: Schema.Struct({ id: Schema.Number }) })) {}
export const Ping = Rpc.make("Ping", { payload: Schema.Struct({ at: Schema.Date }) })
`
      )
      // By name, so a run that finds no RPC group fails here. Ping's success is the same Void as Extra's: one test.
      expect(run.rows).toEqual({
        ...HELLO_PASSES,
        [title("ExtraRpcs.Extra.payload")]: "✓",
        [title("ExtraRpcs.Extra.success")]: "✓",
        [title("Ping.payload")]: "✓",
        [title("ExtraRpcs.Extra.exit")]: "✓",
        [title("Ping.exit")]: "✓"
      })
      expect(run.code).toBe(0)
    }), 120_000)

  it.effect("an RPC's error Schema → a passing test of its own, and one sent in the exit", () => coversRpcError, 120_000)

  it.effect("a Schema effect can't generate values for → its own test fails with its name and the fix; the others run", () =>
    Effect.gen(function*() {
      const run = yield* runWireWith("export const Opaque = Schema.declare((u: unknown): u is URL => u instanceof URL)\n")
      expect(run.rows).toEqual({ ...HELLO_PASSES, [title("Opaque")]: "×" })
      expect(run.output).toContain("Opaque can't generate values for its round trip: annotate it with toCodecArbitrary")
      expect(run.code).toBe(1)
    }), 120_000)

  it.effect("a Schema that loses its value on the way → its own test fails", () => losesItsValue, 120_000)

  it.effect("an RPC whose error union decodes one member as another → its exit's test and that member's fail", () => decodesOneErrorAsAnother, 120_000)

  it.effect("an RPC that refuses its own payload → the payload's test under its parse options fails", () => refusesItsOwnPayload, 120_000)

  it.effect("an RPC that refuses its own stream's chunks → the chunks' test under its parse options fails", () => refusesItsOwnChunks, 120_000)

  it.effect("an RPC's error that is a union → a test for each member, by place and identifier; a failure prints both errors' fields", () => testsEachMember, 120_000)

  it.effect("an RPC's error that is a oneOf union → one test of the whole union, which passes", () => keepsOneOfWhole, 120_000)

  it.effect("two classes with one tag → a union of them passes on its own; in an exit the second's test fails and names both", () => tellsClassesApartInAnExit, 120_000)

  it.effect("a Schema effect validates asynchronously, also in a union and in an RPC's error → passing tests", () => waitsForAsyncSchemas, 120_000)

  it.effect("an error effect can't generate, of an RPC, its stream or its middleware → its test and the exit's say which it is", () => namesWhatToAnnotate, 120_000)

  it.effect("a middleware error effect finds no value for → its own test fails as exhausted", () => findsNoValue, 120_000)

  it.effect("a protocol that exports nothing (hello deleted) → one skipped test beside the calibration, exit 0", () =>
    Effect.gen(function*() {
      const root = yield* restoresProtocol
      const fs = yield* FileSystem.FileSystem
      yield* write(root, INDEX, "export {}\n")
      yield* fs.remove(`${root}/protocol/src/hello.test.ts`)
      const run = yield* runWire
      expect(run.rows).toEqual({ "no Schema exported yet": "↓", ...CALIBRATED })
      expect(run.output).toContain("1 skipped")
      expect(run.code).toBe(0)
    }), 120_000)

  it.effect("a streaming RPC → a test for the stream's element, none for the stream itself", () =>
    Effect.gen(function*() {
      const run = yield* runWireWith(
        `export class StreamRpcs extends RpcGroup.make(Rpc.make("Count", { success: Schema.Number, stream: true })) {}
`
      )
      expect(run.rows).toMatchObject({
        ...HELLO_PASSES,
        [title("StreamRpcs.Count.success.stream")]: "✓",
        [title("StreamRpcs.Count.exit")]: "✓"
      })
      expect(run.rows).not.toHaveProperty([title("StreamRpcs.Count.success")])
      expect(run.code).toBe(0)
    }), 120_000)

  it.effect("a streaming RPC with an error → a test for the stream's error beside its element's, and one sent in the exit", () => coversStreamError, 120_000)
})
