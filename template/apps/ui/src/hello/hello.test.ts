import { describe, expect, it } from "@effect/vitest"
import { Deferred, Effect, Layer, Ref } from "effect"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { HelloClient } from "../platform/index.ts"
import { HelloClientTest } from "../platform/testing/index.ts"
import { Hello } from "./index.ts"

const name = HtmlLocator.role("textbox", { name: "Name" })
const status = HtmlLocator.role("status")
const alert = HtmlLocator.role("alert")
// The one button: it reads "Greet", or "Greeting…" while a Greet runs.
const button = HtmlLocator.role("button")
const form = Locator.tag("form")

/** A HelloClient that greets once, then fails as a dead server does; calls counts every call. */
const flakyClient = (calls: Ref.Ref<number>) =>
  Layer.succeed(HelloClient, HelloClient.of({
    greet: (who) =>
      Ref.getAndUpdate(calls, (count) => count + 1).pipe(
        Effect.flatMap((count) => count === 0 ? Effect.succeed(`Hello, ${who}!`) : Effect.fail("Can't reach the server."))
      )
  }))

/**
 * Two submits with no render between them, so the view's handler still reads running as false for both: one Greet
 * starts, and the greeting shown is that call's. Each call waits on its own gate and greets with its number.
 */
const twoSubmitsBeforeARerender = Effect.gen(function*() {
  const gates = yield* Ref.make<ReadonlyArray<Deferred.Deferred<void>>>([])
  const numbered = HelloClient.of({
    greet: (who) =>
      Effect.gen(function*() {
        const gate = yield* Deferred.make<void>()
        const call = (yield* Ref.updateAndGet(gates, (all) => [...all, gate])).length
        yield* Deferred.await(gate)
        return `Hello, ${who}! (call ${call})`
      })
  })
  const root = yield* TestHost.mount(Hello, {}).pipe(Effect.provide(Layer.succeed(HelloClient, numbered)))
  Locator.fire(root.get(name), "input", { value: "probe" })
  yield* TestHost.settle
  // Two submits with no render between them: the view's handler still reads running as false for both.
  Locator.fire(root.get(form), "submit")
  Locator.fire(root.get(form), "submit")
  yield* TestHost.settle
  const started = yield* Ref.get(gates)
  expect(started.length).toBe(1)
  // Every call that started is answered in order, so a second call's reply, had it started, would show last.
  for (const gate of started) {
    yield* Deferred.succeed(gate, undefined)
  }
  yield* TestHost.settle
  expect(Locator.textOf(root.get(status))).toBe("Hello, probe! (call 1)")
}).pipe(Effect.scoped, Effect.provide(TestHost.layer()))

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

  it.effect("Greet keeps keyboard focus while the call runs and after it, shows it is busy, and a press while it runs does nothing", () =>
    Effect.gen(function*() {
      const gate = yield* Deferred.make<void>()
      const calls = yield* Ref.make(0)
      const counted = HelloClient.of({
        greet: (who) => Ref.update(calls, (count) => count + 1).pipe(Effect.andThen(Deferred.await(gate)), Effect.as(`Hello, ${who}!`))
      })
      const play = yield* HtmlPlay.make(Hello, {}).pipe(Effect.provide(Layer.succeed(HelloClient, counted)))
      yield* play.type(name, "probe")
      // A click focuses the button, as Chromium does; disabling it while the call runs would drop that focus.
      yield* play.click(button)
      yield* play.expect(button).toHaveAttribute("aria-disabled", "true")
      yield* play.expect(button).toHaveText("Greeting…")
      yield* play.expect(form).toHaveAttribute("aria-busy", "true")
      yield* play.expect(button).toBeFocused()
      yield* play.click(button)
      yield* play.expectIgnored()
      yield* Deferred.succeed(gate, undefined)
      yield* play.expect(status).toHaveText("Hello, probe!")
      yield* play.expect(button).toHaveText("Greet")
      yield* play.expect(form).toHaveAttribute("aria-busy", false)
      yield* play.expect(button).toBeFocused()
      expect(yield* Ref.get(calls)).toBe(1)
    }).pipe(Effect.provide(TestHost.layer())))

  it.effect("two submits before a rerender start one Greet, and the greeting shown is that call's: update rejects a submit while one is in flight", () =>
    twoSubmitsBeforeARerender)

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
