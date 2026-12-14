import { describe, expect, it } from "@effect/vitest"
import { Arbitrary, Context, Effect, Formatter, Predicate, Result, Schema, SchemaAST } from "effect"
import { Rpc, RpcMiddleware, RpcSchema } from "effect/rpc"

/**
 * Every Schema index.ts exports, and every payload, success and error of the RPCs it exports, survives the wire for
 * generated values. So does each RPC's whole response, its exit: the success, the errors, its middleware's errors and
 * the defects, as one Schema. Schemas and RPCs are found at run time, so a new one is covered as soon as it is
 * exported.
 */

/**
 * A namespace import on purpose: this test collects every export, so it can't name them. import/no-namespace refuses
 * the static form, and its point stands everywhere else: import the names you use. This is a reviewed exception for
 * this one test, not a pattern to copy into other code or other tests.
 */
const Protocol = await import("./index.ts")

type WireSchema = Schema.Codec<unknown, unknown>

interface Found {
  readonly name: string
  readonly schema: WireSchema
  /** The parse options to encode and decode with; effect's defaults if absent. */
  readonly options?: SchemaAST.ParseOptions
  /** How many generated values to try; effect's default, 100, if absent. */
  readonly runs?: number
}

interface FoundRpc {
  readonly name: string
  readonly rpc: Rpc.AnyWithProps
}

/**
 * Trusts the protocol's rule that its Schemas need no services: isSchema can't see a codec's services. One that does
 * need a service fails its own test below with effect's missing-service error.
 */
const isWireSchema = (schema: Schema.Top): schema is Schema.Top & WireSchema => Schema.isSchema(schema)

/** effect exports no guard for RpcGroup, and a group carries no marker at run time, so this reads its requests map. */
const isRpcGroup = (u: unknown): u is { readonly requests: ReadonlyMap<string, Rpc.AnyWithProps> } =>
  Predicate.hasProperty(u, "requests") && Predicate.isMap(u.requests) && [...u.requests.values()].every(Rpc.isRpc)

/** The Schema under its name; a stream's element and error Schemas instead of the stream; nothing for Never. */
const found = (name: string, schema: Schema.Top): ReadonlyArray<Found> => {
  if (RpcSchema.isStreamSchema(schema)) {
    return [...found(`${name}.stream`, schema.success), ...found(`${name}.streamError`, schema.error)]
  }
  return isWireSchema(schema) && !SchemaAST.isNever(schema.ast) ? [{ name, schema }] : []
}

/** Each distinct RPC once, under its own export's name or its group's export and its tag, whichever comes first. */
const rpcsOf = (exported: ReadonlyArray<readonly [string, unknown]>): ReadonlyArray<FoundRpc> => {
  const all = exported.flatMap(([name, value]): ReadonlyArray<FoundRpc> => {
    if (Rpc.isRpc(value)) {
      return [{ name, rpc: value }]
    }
    return isRpcGroup(value) ? [...value.requests].map(([tag, rpc]) => ({ name: `${name}.${tag}`, rpc })) : []
  })
  return all.filter(({ rpc }, index) => all.findIndex((other) => other.rpc === rpc) === index)
}

const inRpc = (name: string, rpc: Rpc.AnyWithProps): ReadonlyArray<Found> => [
  ...found(`${name}.payload`, rpc.payloadSchema),
  ...found(`${name}.success`, rpc.successSchema),
  ...found(`${name}.error`, rpc.errorSchema)
]

/** Each distinct Schema once, under its own export's name if it has one, otherwise the first RPC field it is in. */
const schemasOf = (exported: ReadonlyArray<readonly [string, unknown]>): ReadonlyArray<Found> => {
  const all = [
    ...exported.flatMap(([name, value]) => Schema.isSchema(value) ? found(name, value) : []),
    ...rpcsOf(exported).flatMap(({ name, rpc }) => inRpc(name, rpc))
  ]
  return all.filter(({ schema }, index) => all.findIndex((other) => other.schema === schema) === index)
}

/**
 * An RPC's exit, as the server encodes it and the client decodes it, both under the RPC's own parse options. Its errors
 * and its middleware's are one union there, so one can come back as another though each survives on its own. Few
 * generated values show that: 100 runs missed it for 1 seed in 1 000 with Shadowed below, and 200 for none of 20 000.
 */
const exitOf = (name: string, rpc: Rpc.Any): ReadonlyArray<Found> => {
  const schema = Rpc.exitSchema(rpc)
  return isWireSchema(schema)
    ? [{ name: `${name}.exit`, schema, options: Context.get(rpc.annotations, Rpc.ParseOptions), runs: 200 }]
    : []
}

/**
 * There and back as RpcSerialization.layerJson does it in both apps: the Schema's JSON codec, JSON.stringify, then
 * JSON.parse (in fromJsonString) and the codec again. If the apps move to another serialization, change it here too.
 */
const overWire = <A>(schema: Schema.Codec<A, unknown>, value: A, options?: SchemaAST.ParseOptions) => {
  const codec = Schema.toCodecJson(schema)
  return Schema.encodeEffect(codec, options)(value).pipe(
    Effect.map((encoded) => JSON.stringify(encoded)),
    Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(codec), options))
  )
}

/**
 * Whether this Node has a bug in JSON.parse that was fixed in Node 24.22.1. It can take an object key that JSON
 * escapes, one with a quote, a backslash or a control character in it, for another that it read in the same place
 * before: after the first text here, Node 24.13.0 reads the key "\t" in the second as "\\". Exits meet the bug, as a
 * generated defect is any JSON: it failed about 1 test run in 50 for a protocol of 20 sound RPCs. The server has the
 * bug too, so update Node: with the fix this is false, and no test here excuses a changed key.
 */
const misreadsKeys = [String.raw`{"a":0,"\\":1}`, String.raw`{"a":0,"\t":1}`].every((json) =>
  Object.hasOwn(JSON.parse(json), "\\")
)

/** Whether two values differ only in keys that JSON escapes: printed, they are the same once each such key is "\\". */
const onlyEscapedKeysDiffer = <A>(value: A, back: A): boolean => {
  const printed = [Formatter.format(value), Formatter.format(back)]
  const masked = printed.map((text) => text.replaceAll(/"[^"\\]*\\.(?:[^"\\]|\\.)*":/gu, String.raw`"\\":`))
  return printed[0] !== printed[1] && masked[0] === masked[1]
}

/**
 * The property every test here checks, the calibration's too: a value comes back from the wire as it was. On a Node
 * with that bug, and on no other, a key that JSON escapes may come back as another such key. What that loses, there: a
 * Schema whose only fault is that it turns one such key into another passes.
 */
const survives = <A>(schema: Schema.Codec<A, unknown>, value: A, options?: SchemaAST.ParseOptions) =>
  overWire(schema, value, options).pipe(
    Effect.map((back) =>
      Schema.toEquivalence(schema)(value, back) || (misreadsKeys && onlyEscapedKeysDiffer(value, back))
    )
  )

const roundTrips = ({ name, options, runs, schema }: Found): void => {
  const title = `${name} round-trips over the wire`
  // it.live.prop throws here, before it registers a test, when effect can't derive generated values from the Schema.
  // That Schema gets a failing test of its own instead, so the others still run.
  const registered = Result.try(() =>
    it.live.prop(title, { value: schema }, ({ value }) => survives(schema, value, options), { arbitrary: { runs } })
  )
  if (Result.isFailure(registered)) {
    const { failure } = registered
    it(title, () => {
      expect.fail(
        `${name} can't generate values for its round trip: annotate it with toCodecArbitrary (see effect's ` +
          `Schema.declare); ${failure instanceof Error ? failure.message : String(failure)}`
      )
    })
  }
}

describe("the protocol's wire shapes", () => {
  const exported = Object.entries(Protocol)
  const all = [...schemasOf(exported), ...rpcsOf(exported).flatMap(({ name, rpc }) => exitOf(name, rpc))]
  all.forEach(roundTrips)
  if (all.length === 0) {
    it.skip("no Schema exported yet", () => {})
  }
})

/** Checks an RPC's exit as its test above would, with a fixed seed, so it gives the same result on every run. */
const checkExit = (rpc: Rpc.Any) =>
  Effect.forEach(exitOf(rpc._tag, rpc), ({ options, schema }) =>
    Arbitrary.checkEffect(Arbitrary.schema(schema), (value) => survives(schema, value, options), { seed: 1 }))

/**
 * Proves that an exit's test can fail, on two RPCs that only this file has. Shadowed is broken on purpose: its own
 * error is a number sent as a string and its middleware's is a string, so the middleware's "403" comes back as the
 * number 403. Sound's two errors can't be taken for one another.
 */
describe("the wire test's calibration", () => {
  class Auth extends RpcMiddleware.Service<Auth>()("Auth", { error: Schema.String }) {}
  const Sound = Rpc.make("Sound", {
    error: Schema.Struct({ _tag: Schema.Literal("Refused"), reason: Schema.String })
  }).middleware(Auth)
  const Shadowed = Rpc.make("Shadowed", { error: Schema.FiniteFromString }).middleware(Auth)

  it.effect("an RPC whose errors survive the wire passes", () =>
    Effect.gen(function*() {
      const [result] = yield* checkExit(Sound)
      expect(result?._tag).toBe("Passed")
    }))

  it.effect("an RPC whose error union decodes one member as another fails", () =>
    Effect.gen(function*() {
      const [result] = yield* checkExit(Shadowed)
      expect(result?._tag).toBe("Falsified")
      // The value came back different. A codec that failed would be a PropertyError.
      expect(result).toHaveProperty("failure._tag", "ReturnedFalse")
    }))
})
