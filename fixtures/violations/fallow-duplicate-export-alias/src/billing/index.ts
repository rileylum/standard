import { Effect } from "effect"
import { logLine, readEnv } from "../platform/index.ts"

/** Greets the current user through the platform module. */
export const greet: Effect.Effect<void> = Effect.gen(function*() {
  const name = yield* readEnv("USER")
  yield* logLine(`hello ${name ?? "world"}`)
})

/** The price of one seat, in cents. */
const price = 100

// One binding exported under two names: the old name was kept for callers that haven't moved.
export { price, price as oldPrice }
