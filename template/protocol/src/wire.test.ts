import { describe, expect, it } from "@effect/vitest"
import { Effect, Predicate, Result, Schema, SchemaAST } from "effect"
import { Rpc, RpcSchema } from "effect/rpc"

/**
 * Every Schema index.ts exports, and every payload, success and error of the RPCs it exports, survives the wire for
 * generated values. The Schemas are found at run time, so a new one is covered as soon as it is exported.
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

const inRpc = (name: string, rpc: Rpc.AnyWithProps): ReadonlyArray<Found> => [
  ...found(`${name}.payload`, rpc.payloadSchema),
  ...found(`${name}.success`, rpc.successSchema),
  ...found(`${name}.error`, rpc.errorSchema)
]

/** Each distinct Schema once, under its own export's name if it has one, otherwise the first RPC field it is in. */
const schemasOf = (exported: ReadonlyArray<readonly [string, unknown]>): ReadonlyArray<Found> => {
  const all = [
    ...exported.flatMap(([name, value]) => Schema.isSchema(value) ? found(name, value) : []),
    ...exported.flatMap(([name, value]) => {
      if (Rpc.isRpc(value)) {
        return inRpc(name, value)
      }
      return isRpcGroup(value)
        ? [...value.requests].flatMap(([tag, rpc]) => Rpc.isRpc(rpc) ? inRpc(`${name}.${tag}`, rpc) : [])
        : []
    })
  ]
  return all.filter(({ schema }, index) => all.findIndex((other) => other.schema === schema) === index)
}

/**
 * There and back as RpcSerialization.layerJson does it in both apps: the Schema's JSON codec, JSON.stringify, then
 * JSON.parse (in fromJsonString) and the codec again. If the apps move to another serialization, change it here too.
 */
const overWire = <A>(schema: Schema.Codec<A, unknown>, value: A) => {
  const codec = Schema.toCodecJson(schema)
  return Schema.encodeEffect(codec)(value).pipe(
    Effect.map((encoded) => JSON.stringify(encoded)),
    Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(codec)))
  )
}

const roundTrips = ({ name, schema }: Found): void => {
  const title = `${name} round-trips over the wire`
  // it.live.prop throws here, before it registers a test, when effect can't derive generated values from the Schema.
  // That Schema gets a failing test of its own instead, so the others still run.
  const registered = Result.try(() =>
    it.live.prop(title, { value: schema }, ({ value }) =>
      overWire(schema, value).pipe(Effect.map((back) => Schema.toEquivalence(schema)(value, back))))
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
  const schemas = schemasOf(Object.entries(Protocol))
  schemas.forEach(roundTrips)
  if (schemas.length === 0) {
    it.skip("no Schema exported yet", () => {})
  }
})
