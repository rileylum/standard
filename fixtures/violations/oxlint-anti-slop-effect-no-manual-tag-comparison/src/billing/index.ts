import { Effect } from "effect"
import { logLine, readEnv } from "../platform/index.ts"

/** Greets the current user through the platform module. */
export const greet: Effect.Effect<void> = Effect.gen(function*() {
  const name = yield* readEnv("USER")
  yield* logLine(`hello ${name ?? "world"}`)
})

/** Whether a result is the paid case. */
export const isPaid = (result: { readonly _tag: "Paid" } | { readonly _tag: "Due" }): boolean => result._tag === "Paid"
