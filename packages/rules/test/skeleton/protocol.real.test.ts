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

/** The file's two tests of its own, which prove that an exit's test can fail. They pass whatever the protocol exports. */
const CALIBRATED = {
  "an RPC whose errors survive the wire passes": "✓",
  "an RPC whose error union decodes one member as another fails": "✓"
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

/** An RPC's inline error Schema gets a row: nothing else here has an error that isn't Never or a stream's. */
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
    [title("FailRpcs.Fail.exit")]: "✓"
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
    [title("WatchRpcs.Watch.exit")]: "✓"
  })
  expect(run.code).toBe(0)
})

/**
 * Shadowed's own error is a number sent as a string and its middleware's is a string, so "403" from the middleware comes
 * back as the number 403. Each Schema passes on its own; only the exit, where the two are one union, shows it.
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
    [title("Shadowed.exit")]: "×"
  })
  expect(run.output).toContain("Property falsified")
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

  it.effect("an RPC's error Schema → a passing test of its own", () => coversRpcError, 120_000)

  it.effect("a Schema effect can't generate values for → its own test fails with its name and the fix; the others run", () =>
    Effect.gen(function*() {
      const run = yield* runWireWith("export const Opaque = Schema.declare((u: unknown): u is URL => u instanceof URL)\n")
      expect(run.rows).toEqual({ ...HELLO_PASSES, [title("Opaque")]: "×" })
      expect(run.output).toContain("Opaque can't generate values for its round trip: annotate it with toCodecArbitrary")
      expect(run.code).toBe(1)
    }), 120_000)

  it.effect("a Schema that loses its value on the way → its own test fails", () => losesItsValue, 120_000)

  it.effect("an RPC whose error union decodes one member as another → its exit test fails; the others pass", () => decodesOneErrorAsAnother, 120_000)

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

  it.effect("a streaming RPC with an error → a test for the stream's error beside its element's", () => coversStreamError, 120_000)
})
