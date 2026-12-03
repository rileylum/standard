import { Effect, Layer } from "effect"
import { HelloClient } from "../index.ts"

/** A HelloClient for tests: answers as the server does, with no network. */
export const HelloClientTest = Layer.succeed(HelloClient, HelloClient.of({
  greet: (name) => Effect.succeed(`Hello, ${name}!`)
}))
