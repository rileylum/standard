import { Effect } from "effect"
import { greet } from "../billing/index.ts"

/** Runs billing's greeting as an audit step: platform reaching back into billing closes a module cycle. */
export const audit: Effect.Effect<void> = Effect.gen(function*() {
  yield* greet
})
