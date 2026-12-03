import { describe, expect, it } from "@effect/vitest"
import { Deferred, Effect, Layer, Ref } from "effect"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { TestHost } from "effect/ui/testing"
import { HelloClient } from "../platform/index.ts"
import { HelloClientTest } from "../platform/testing/index.ts"
import { Hello } from "./index.ts"

const name = HtmlLocator.role("textbox", { name: "Name" })
const status = HtmlLocator.role("status")
const alert = HtmlLocator.role("alert")
const greet = HtmlLocator.role("button", { name: "Greet" })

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

  it.effect("the status and alert regions are there, empty, before the first Greet", () =>
    Effect.gen(function*() {
      const play = yield* HtmlPlay.make(Hello, {})
      yield* play.expect(status).toHaveText("")
      yield* play.expect(alert).toHaveText("")
    }).pipe(Effect.provide(HelloClientTest.pipe(Layer.provideMerge(TestHost.layer())))))

  it.effect("Greet keeps keyboard focus while the call runs and after it, and a press while it runs does nothing", () =>
    Effect.gen(function*() {
      const gate = yield* Deferred.make<void>()
      const calls = yield* Ref.make(0)
      const counted = HelloClient.of({
        greet: (who) => Ref.update(calls, (count) => count + 1).pipe(Effect.andThen(Deferred.await(gate)), Effect.as(`Hello, ${who}!`))
      })
      const play = yield* HtmlPlay.make(Hello, {}).pipe(Effect.provide(Layer.succeed(HelloClient, counted)))
      yield* play.type(name, "probe")
      // A click focuses the button, as Chromium does; disabling it while the call runs would drop that focus.
      yield* play.click(greet)
      yield* play.expect(greet).toHaveAttribute("aria-disabled", "true")
      yield* play.expect(greet).toBeFocused()
      yield* play.click(greet)
      yield* play.expectIgnored()
      yield* Deferred.succeed(gate, undefined)
      yield* play.expect(status).toHaveText("Hello, probe!")
      yield* play.expect(greet).toBeFocused()
      expect(yield* Ref.get(calls)).toBe(1)
    }).pipe(Effect.provide(TestHost.layer())))

  it.effect("a blank name doesn't call the server and asks for a name", () =>
    Effect.gen(function*() {
      const calls = yield* Ref.make(0)
      const play = yield* HtmlPlay.make(Hello, {}).pipe(Effect.provide(flakyClient(calls)))
      yield* play.click("Greet")
      yield* play.expect(alert).toHaveText("Enter a name.")
      yield* play.type(name, "   ")
      yield* play.click("Greet")
      yield* play.expect(alert).toHaveText("Enter a name.")
      yield* play.expect(status).toHaveText("")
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
      yield* play.expect(status).toHaveText("")
    }).pipe(Effect.provide(TestHost.layer())))
})
