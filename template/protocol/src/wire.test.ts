import { describe, expect, it } from "@effect/vitest"
import {
  Arbitrary,
  Context,
  Effect,
  Equal,
  Exit,
  Formatter,
  Option,
  Predicate,
  Result,
  Schema,
  SchemaAST
} from "effect"
import { Rpc, RpcMiddleware, RpcSchema } from "effect/rpc"

/**
 * Every Schema index.ts exports, and every payload, success and error of the RPCs it exports, survives the wire for
 * generated values. So does each RPC's whole response, its exit: the success, the errors, its middleware's errors and
 * the defects, as one Schema. Each of those errors also has a test of its own, sent in that exit; one that is a union
 * has a test for each member instead, unless it is a oneOf union. Schemas and RPCs are found at run time, so a new one
 * is covered as soon as it is exported.
 */

/**
 * A namespace import on purpose: this test collects every export, so it can't name them. import/no-namespace refuses
 * the static form, and its point stands everywhere else: import the names you use. This is a reviewed exception for
 * this one test, not a pattern to copy into other code or other tests.
 */
const Protocol = await import("./index.ts")

type WireSchema = Schema.Codec<unknown, unknown>

/** An RPC's exit; error is the union of every error it can carry. */
type ExitSchema = Schema.Codec<Exit.Exit<unknown, unknown>, unknown> & { readonly error: Schema.Constraint }

/** A Schema that generated values are made of, and what a message calls it. */
interface Part {
  readonly called: string
  readonly schema: Schema.Constraint
}

interface Found {
  readonly name: string
  /** Generates the values, and compares each with what came back for it. */
  readonly schema: WireSchema
  /** What that Schema is made of: if it can't generate values, the message names the parts to annotate. */
  readonly parts: ReadonlyArray<Part>
  /** The exit to send each value in, as its error; on its own if absent. */
  readonly exit?: ExitSchema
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
const found = (name: string, schema: Schema.Top, called = "it"): ReadonlyArray<Found> => {
  if (RpcSchema.isStreamSchema(schema)) {
    return [...found(`${name}.stream`, schema.success), ...found(`${name}.streamError`, schema.error)]
  }
  return isWireSchema(schema) && !SchemaAST.isNever(schema.ast) ? [{ name, schema, parts: [{ called, schema }] }] : []
}

/** A Schema that isn't split, and its place in the one it was taken from: "" if that is itself, or [1], or [1][0]. */
interface Member {
  readonly place: string
  readonly schema: Schema.Top
}

/**
 * A union's members, each union among them split in turn; any other Schema is its own only member. A member's place
 * ends with its identifier, if it has one: for a Schema.TaggedError, its tag. The union's checks go with each member,
 * so none has a value they refuse. A oneOf union stays whole, and so does a union in it: it refuses a value that two of
 * its members accept, and each of those would make it. effect compares any other by the one member that accepts it.
 */
const membersOf = (ast: SchemaAST.AST, place = ""): ReadonlyArray<Member> => {
  if (SchemaAST.isSuspend(ast)) {
    return membersOf(ast.thunk(), place)
  }
  if (!SchemaAST.isUnion(ast) || ast.options?.mode === "oneOf") {
    const identifier = SchemaAST.resolveIdentifier(ast)
    const named = place === "" || identifier === undefined ? place : `${place} (${identifier})`
    return [{ place: named, schema: Schema.make<Schema.Top>(ast) }]
  }
  const { checks, types } = ast
  const members = types.flatMap((type, index) => membersOf(type, `${place}[${index}]`))
  return checks === undefined
    ? members
    : members.map((member) => ({ ...member, schema: member.schema.check(...checks) }))
}

/** An error that an exit can carry, under its name; if it is split, each member, under that name and its place. */
const errorOf = (name: string, error: Schema.Top, called: string): ReadonlyArray<Found> =>
  membersOf(error.ast).flatMap(({ place, schema }) =>
    found(`${name}${place}`, schema, place === "" ? called : `member ${place} of ${called}`)
  )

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
 * What an RPC sends outside its exit (its payload and its stream's chunks) under the RPC's own parse options, if it
 * sets any: the tests of their Schemas don't use them. A chunk is a non-empty array of the stream's elements.
 */
const underOptions = ({ name, rpc }: FoundRpc): ReadonlyArray<Found> => {
  const options = Context.get(rpc.annotations, Rpc.ParseOptions)
  if (options === Rpc.ParseOptions.defaultValue()) {
    return []
  }
  const payload = found(`${name}.payload under its parse options`, rpc.payloadSchema, "the RPC's payload")
  const elements = RpcSchema.isStreamSchema(rpc.successSchema)
    ? found(`${name}.success.stream under its parse options`, rpc.successSchema.success, "the RPC's stream element")
    : []
  const chunks = elements.map((element) => ({ ...element, schema: Schema.NonEmptyArray(element.schema) }))
  return [...payload, ...chunks].map((sent) => ({ ...sent, options }))
}

/**
 * An RPC's exit, as the server encodes it and the client decodes it, both under the RPC's own parse options, and then
 * each error it can carry, sent in that exit. The errors are one union there, so one can come back as another, or
 * without some of its fields, though each survives on its own. The exit's test can miss that, because it generates and
 * compares an error by the whole union; the error's own test does both by that error's Schema. A union among the errors
 * would miss it the same way, so each of its members has the test. Few of an exit's values show such a fault: 100 runs
 * missed Shadowed's, below, for 1 seed in 1 000, and 200 runs for none of 20 000.
 */
const exitOf = ({ name, rpc }: FoundRpc): ReadonlyArray<Found> => {
  const exit = Rpc.exitSchema(rpc)
  if (!isWireSchema(exit)) {
    return []
  }
  const sent = { options: Context.get(rpc.annotations, Rpc.ParseOptions), runs: 200 }
  const errors = [
    ...errorOf(`${name}.exit.error`, rpc.errorSchema, "the RPC's error"),
    ...(RpcSchema.isStreamSchema(rpc.successSchema)
      ? errorOf(`${name}.exit.streamError`, rpc.successSchema.error, "the RPC's stream error")
      : []),
    ...[...rpc.middlewares].flatMap(({ error, key }) =>
      errorOf(`${name}.exit.middleware.${key}`, error, `the error of the RPC's middleware ${key}`)
    )
  ]
  const parts = [
    { called: "the RPC's success", schema: exit.value },
    ...errors.flatMap((error) => error.parts),
    { called: "the RPC's defect", schema: exit.defect }
  ]
  return [
    { name: `${name}.exit`, schema: exit, parts, ...sent },
    ...errors.map((error) => ({ ...error, exit, ...sent }))
  ]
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

/** What a value comes back as. An error sent in an exit is taken out of it again; an exit with none is given whole. */
const comesBackAs = <A>({ exit, options, schema }: Found, value: A) =>
  exit === undefined
    ? overWire(schema, value, options)
    : overWire(exit, Exit.fail(value), options).pipe(
      Effect.map((back) => Option.getOrElse(Exit.findErrorOption(back), () => back))
    )

/** The class that a value is an instance of, such as a Schema.TaggedError; Object if it is of none. */
const classOf = <A>(value: A) =>
  Predicate.hasProperty(value, "constructor") && Predicate.isFunction(value.constructor) ? value.constructor : Object

/**
 * What a Schema's own equivalence or formatter gives, or what effect's general one does if it throws. Both look for a
 * value's member of a union with a guard that can't wait, so they throw if effect validates a member asynchronously.
 */
const bySchema = <A>(own: () => A, general: () => A): A => Result.getOrElse(Result.try(own), general)

/** A value as a failure prints it: by its Schema, because Formatter prints an error's name and none of its fields. */
const printed = <A>(schema: Schema.Constraint, value: A): string =>
  bySchema(() => Schema.toFormatter(schema)(value), () => Formatter.format(value))

/**
 * The property every test here checks, the calibration's too: a value comes back from the wire as it was. What came
 * back must also be a value of the Schema, because toEquivalence takes that for granted: it finds a value equal to the
 * same one without a required field. And an error sent in an exit must come back as an instance of the same Schema
 * class, if it is of one, because effect takes two classes with one identifier (a Schema.TaggedError's is its tag) for
 * the same. Only an exit's errors are held to that: on its own, a union of two such classes passes.
 */
const survives = <A>(sent: Found, value: A) =>
  Effect.gen(function*() {
    const back = yield* comesBackAs(sent, value)
    const valid = yield* Effect.isSuccess(Schema.decodeUnknownEffect(Schema.toType(sent.schema), sent.options)(back))
    const equal = valid &&
      bySchema(() => Schema.toEquivalence(sent.schema)(value, back), () => Equal.equals(value, back))
    const sentClass = classOf(value)
    const backClass = classOf(back)
    if (equal && (sent.exit === undefined || !Schema.isSchema(sentClass) || backClass === sentClass)) {
      return true
    }
    const before = printed(sent.schema, value)
    return yield* Effect.fail(
      equal
        ? `${before}, an instance of ${sentClass.name}, came back as one of another class, ${backClass.name}`
        : `${before} came back as ${printed(sent.exit?.error ?? sent.schema, back)}`
    )
  })

const roundTrips = (sent: Found): void => {
  const title = `${sent.name} round-trips over the wire`
  // it.live.prop throws here, before it registers a test, when effect can't derive generated values from the Schema.
  // That Schema gets a failing test of its own instead, so the others still run.
  const registered = Result.try(() =>
    it.live.prop(title, { value: sent.schema }, ({ value }) => survives(sent, value), {
      arbitrary: { runs: sent.runs }
    })
  )
  if (Result.isFailure(registered)) {
    const { failure } = registered
    const toAnnotate = sent.parts
      .filter(({ schema }) => Result.isFailure(Result.try(() => Arbitrary.schema(schema))))
      .map(({ called }) => called)
      .join(" and ")
    it(title, () => {
      expect.fail(
        `${sent.name} can't generate values for its round trip: annotate ${toAnnotate} with toCodecArbitrary (see ` +
          `effect's Schema.declare); ${failure instanceof Error ? failure.message : String(failure)}`
      )
    })
  }
}

describe("the protocol's wire shapes", () => {
  const exported = Object.entries(Protocol)
  const all = [...schemasOf(exported), ...rpcsOf(exported).flatMap((rpc) => [...underOptions(rpc), ...exitOf(rpc)])]
  all.forEach(roundTrips)
  if (all.length === 0) {
    it.skip("no Schema exported yet", () => {})
  }
})

/**
 * Checks an RPC's exit and each of its errors as their tests above would, with as many runs, but from a fixed seed, so
 * it gives the same results on every run: by name, "passed" or what the failed test would print.
 */
const checkExit = (rpc: Rpc.Any) =>
  Effect.forEach(rpcsOf([[rpc._tag, rpc]]).flatMap(exitOf), (sent) =>
    Arbitrary.checkEffect(Arbitrary.schema(sent.schema), (value) => survives(sent, value), {
      runs: sent.runs,
      seed: 1
    }).pipe(
      Effect.map((result) => [sent.name, Arbitrary.formatCheckFailure(result) ?? "passed"] as const)
    )).pipe(Effect.map(Object.fromEntries))

/**
 * Proves that the tests of an exit can fail, on four RPCs that only this file has. Three are broken on purpose.
 * Shadowed's own error is a number sent as a string and its middleware's is a string, so the middleware's "403" comes
 * back as the number 403. Overlap's own error is also a member of its middleware's, beside one that has a reason too:
 * that one goes out as Overlap's own, and the reason is lost. The two are a union in a union, so it shows only if both
 * are split. Twins' errors are two classes with one tag, so its middleware's comes back as its own. Sound's two errors
 * can't be taken for one another.
 */
describe("the wire test's calibration", () => {
  class Auth extends RpcMiddleware.Service<Auth>()("Auth", { error: Schema.String }) {}
  const Short = Schema.Struct({ code: Schema.String })
  const Long = Schema.Struct({ code: Schema.String, reason: Schema.String })
  class Quota extends RpcMiddleware.Service<Quota>()("Quota", { error: Schema.NullOr(Schema.Union([Long, Short])) }) {}
  class Refused extends Schema.TaggedError<Refused>()("Refused", {}) {}
  class Expired extends Schema.TaggedError<Expired>()("Refused", {}) {}
  class Session extends RpcMiddleware.Service<Session>()("Session", { error: Expired }) {}
  const Sound = Rpc.make("Sound", {
    error: Schema.Struct({ _tag: Schema.Literal("Refused"), reason: Schema.String })
  }).middleware(Auth)
  const Shadowed = Rpc.make("Shadowed", { error: Schema.FiniteFromString }).middleware(Auth)
  const Overlap = Rpc.make("Overlap", { error: Short }).middleware(Quota)
  const Twins = Rpc.make("Twins", { error: Refused }).middleware(Session)

  /** Printed with a failure below: nothing in the protocol can cause one. */
  const ownRpc = "only wire.test.ts has this RPC: if an effect update changed its result, fix the RPC, not the protocol"
  const changed = expect.stringContaining("came back as")
  const ofAnotherClass = expect.stringContaining("an instance of Expired, came back as one of another class, Refused")

  it.effect("an RPC whose errors survive the wire passes", () =>
    Effect.gen(function*() {
      expect(yield* checkExit(Sound), ownRpc).toEqual({
        "Sound.exit": "passed",
        "Sound.exit.error": "passed",
        "Sound.exit.middleware.Auth": "passed"
      })
    }))

  it.effect("an RPC whose error union decodes one member as another fails", () =>
    Effect.gen(function*() {
      expect(yield* checkExit(Shadowed), ownRpc).toEqual({
        "Shadowed.exit": changed,
        "Shadowed.exit.error": "passed",
        "Shadowed.exit.middleware.Auth": changed
      })
    }))

  it.effect("an RPC whose error union drops a field of one member fails", () =>
    Effect.gen(function*() {
      expect(yield* checkExit(Overlap), ownRpc).toMatchObject({ "Overlap.exit.middleware.Quota[0][0]": changed })
    }))

  it.effect("an RPC with two error classes of one tag fails", () =>
    Effect.gen(function*() {
      expect(yield* checkExit(Twins), ownRpc).toMatchObject({ "Twins.exit.middleware.Session": ofAnotherClass })
    }))
})
