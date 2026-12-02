import { Effect } from "effect"

/** Older billing code that fails with the global Error; its two findings are baselined. */
export const refund = (amount: number): Effect.Effect<number, Error> =>
  amount > 0 ? Effect.succeed(amount) : Effect.fail(new Error("refund must be positive"))

export const charge = (amount: number): Effect.Effect<number, Error> =>
  amount > 0 ? Effect.succeed(amount) : Effect.fail(new Error("charge must be positive"))
