import { Effect } from "effect"
import { balance } from "../ledger/index.ts"
import { logLine, readEnv } from "../platform/index.ts"

/** Greets the current user through the platform module. */
export const greet: Effect.Effect<void> = Effect.gen(function*() {
  const name = yield* readEnv("USER")
  yield* logLine(`hello ${name ?? "world"}, you owe ${balance(1)}`)
})
