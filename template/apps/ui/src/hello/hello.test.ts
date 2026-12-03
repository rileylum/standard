import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Ref } from "effect"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { TestHost } from "effect/ui/testing"
import { HelloClient } from "../platform/index.ts"
import { HelloClientTest } from "../platform/testing/index.ts"
import { Hello } from "./index.ts"

const name = HtmlLocator.role("textbox", { name: "Name" })
const status = HtmlLocator.role("status")
const alert = HtmlLocator.role("alert")

/** A HelloClient that greets once, then fails as a dead server does; calls counts every call. */
const flakyClient = (calls: Ref.Ref<number>) =>
  Layer.succeed(HelloClient, HelloClient.of({
    greet: (who) =>
      Ref.getAndUpdate(calls, (count) => count + 1).pipe(
        Effect.flatMap((count) => count === 0 ? Effect.succeed(`Hello, ${who}!`) : Effect.fail("Can't reach the server."))
      )
  }))

describe("ui/hello", () => {
  it.effect("greets the name typed in, with the server's answer", () =>
    Effect.gen(function*() {
      const play = yield* HtmlPlay.make(Hello, {})
      yield* play.type(name, "probe")
      yield* play.click("Greet")
      yield* play.expect(status).toHaveText("Hello, probe!")
    }).pipe(Effect.provide(HelloClientTest.pipe(Layer.provideMerge(TestHost.layer())))))

  it.effect("a blank name doesn't call the server and asks for a name", () =>
    Effect.gen(function*() {
      const calls = yield* Ref.make(0)
      const play = yield* HtmlPlay.make(Hello, {}).pipe(Effect.provide(flakyClient(calls)))
      yield* play.click("Greet")
      yield* play.expect(alert).toHaveText("Enter a name.")
      yield* play.type(name, "   ")
      yield* play.click("Greet")
      yield* play.expect(alert).toHaveText("Enter a name.")
      yield* play.expect(status).toHaveCount(0)
      expect(yield* Ref.get(calls)).toBe(0)
    }).pipe(Effect.provide(TestHost.layer())))

  it.effect("a failed Greet after a greeting shows only the error", () =>
    Effect.gen(function*() {
      const calls = yield* Ref.make(0)
      const play = yield* HtmlPlay.make(Hello, {}).pipe(Effect.provide(flakyClient(calls)))
      yield* play.type(name, "probe")
      yield* play.click("Greet")
      yield* play.expect(status).toHaveText("Hello, probe!")
      yield* play.click("Greet")
      yield* play.expect(alert).toHaveText("Can't reach the server.")
      yield* play.expect(status).toHaveCount(0)
    }).pipe(Effect.provide(TestHost.layer())))
})
