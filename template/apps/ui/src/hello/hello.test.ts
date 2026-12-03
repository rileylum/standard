import { describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { TestHost } from "effect/ui/testing"
import { HelloClientTest } from "../platform/testing/index.ts"
import { Hello } from "./index.ts"

describe("ui/hello", () => {
  it.effect("greets the name typed in, with the server's answer", () =>
    Effect.gen(function*() {
      const play = yield* HtmlPlay.make(Hello, {})
      yield* play.type(HtmlLocator.role("textbox", { name: "Name" }), "probe")
      yield* play.click("Greet")
      yield* play.expect(HtmlLocator.role("status")).toHaveText("Hello, probe!")
    }).pipe(Effect.provide(HelloClientTest.pipe(Layer.provideMerge(TestHost.layer())))))
})
