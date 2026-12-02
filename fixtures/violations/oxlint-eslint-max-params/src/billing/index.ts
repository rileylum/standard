import { Effect } from "effect"
import { logLine, readEnv } from "../platform/index.ts"

/** Greets the current user through the platform module. */
export const greet: Effect.Effect<void> = Effect.gen(function*() {
  const name = yield* readEnv("USER")
  yield* logLine(`hello ${name ?? "world"}`)
})

/** Formats an address from five positional parts; max-params is 4. */
export const formatAddress = (street: string, city: string, region: string, postcode: string, country: string): string =>
  [street, city, region, postcode, country].join(", ")
