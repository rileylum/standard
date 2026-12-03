import { Effect } from "effect"
import { logLine, readEnv } from "../platform/index.ts"
import { summarize } from "./invoice.ts"
import { describe } from "./receipt.ts"

/** Greets the current user through the platform module. */
export const greet: Effect.Effect<void> = Effect.gen(function*() {
  const name = yield* readEnv("USER")
  yield* logLine(`hello ${name ?? "world"}: ${summarize([1, 2])} / ${describe([3])}`)
})
