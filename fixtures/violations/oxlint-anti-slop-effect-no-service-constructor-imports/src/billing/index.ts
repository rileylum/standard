import { Effect } from "effect"
import { logLine, readEnv } from "../platform/index.ts"
import { makeLedger } from "./ledger.ts"

/** Greets the current user through the platform module. */
export const greet: Effect.Effect<void> = Effect.gen(function*() {
  const name = yield* readEnv("USER")
  yield* logLine(`hello ${name ?? "world"}`)
})

/** The billing ledger, built by hand instead of from its Layer. */
export const ledger = makeLedger("billing")
