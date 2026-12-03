import { Effect, Schema } from "effect"
import { logLine, readEnv } from "../platform/index.ts"

/** Greets the current user through the platform module. */
export const greet: Effect.Effect<void> = Effect.gen(function*() {
  const name = yield* readEnv("USER")
  yield* logLine(`hello ${name ?? "world"}`)
})

class Missing extends Schema.TaggedError<Missing>()("Missing", {}) {}
class Denied extends Schema.TaggedError<Denied>()("Denied", {}) {}

/** Loads the account, falling back by hand-matching the error's tag. */
export const load = (denied: boolean): Effect.Effect<string, Missing | Denied> =>
  Effect.fail(denied ? new Denied() : new Missing()).pipe(
    Effect.catch((error) => (error._tag === "Missing" ? Effect.succeed("none") : Effect.fail(error)))
  )
