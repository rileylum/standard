import { describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Card } from "./index.ts"

const Boxed = Html.component({
  name: "Boxed",
  model: Schema.Struct({}),
  message: Schema.Never
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) => Card(h, { title: "Greeting", children: ["inside"] })
})

describe("ui/shared-ui", () => {
  it.effect("a Card renders its title", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(Boxed, {})
      s.expect(HtmlLocator.role("heading", { name: "Greeting" })).toHaveText("Greeting")
    }))
})
