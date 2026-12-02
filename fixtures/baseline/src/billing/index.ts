import { Effect } from "effect"
import { logLine, readEnv } from "../platform/index.ts"

export { charge, refund } from "./legacy.ts"

/** Greets the current user through the platform module. */
export const greet: Effect.Effect<void> = Effect.gen(function*() {
  const name = yield* readEnv("USER")
  yield* logLine(`hello ${name ?? "world"}`)
})
