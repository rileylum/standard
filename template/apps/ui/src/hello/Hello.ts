import { Effect, Schema } from "effect"
import { Command, Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HelloClient } from "../platform/index.ts"
import { Card } from "../shared/ui/index.ts"

/** What Hello's view and its Greet send to its update. Exported for story tests, through index.ts. */
export const HelloMessage = UiSchema.TaggedEnum({
  UpdatedName: { name: Schema.String },
  SubmittedGreetForm: {},
  SucceededGreet: { greeting: Schema.String },
  FailedGreet: { reason: Schema.String }
})

/** Asks the server to greet a name, through the platform's HelloClient. */
export class Greet extends Command.Service<Greet>()("ui/hello/Greet", {
  args: { name: Schema.String },
  success: HelloMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const client = yield* HelloClient
    return ({ name }) =>
      client.greet(name).pipe(Effect.match({
        onSuccess: (greeting) => HelloMessage.SucceededGreet({ greeting }),
        onFailure: (reason) => HelloMessage.FailedGreet({ reason })
      }))
  }))
}

/** A name field and a Greet button; the server's greeting shows in a Card. */
export const Hello = Html.component({
  name: "Hello",
  model: Schema.Struct({
    name: Schema.String,
    greeting: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
    /** A Greet is in flight: set when it starts, cleared by its answer. */
    running: Schema.Boolean
  }),
  message: HelloMessage
}).make({
  init: () => ({ name: "", greeting: null, error: null, running: false }),
  update: {
    UpdatedName: ($, { name }) => $.evolve({ name }),
    // A submit while a Greet is in flight starts nothing: the view may not have rendered "running" yet. A blank name
    // never reaches the server; each Greet clears the last outcome, so only the new one shows.
    SubmittedGreetForm: ($) =>
      $.model.running
        ? $.model
        : $.model.name.trim() === ""
        ? $.evolve({ greeting: null, error: "Enter a name." })
        : $.evolve({ greeting: null, error: null, running: true }).run(Greet.make({ name: $.model.name })),
    SucceededGreet: ($, { greeting }) => $.evolve({ greeting, running: false }),
    FailedGreet: ($, { reason }) => $.evolve({ error: reason, running: false })
  },
  view: (h, model) => {
    // While Greet runs, the form is aria-busy and the button reads "Greeting…". The button stays focusable
    // (aria-disabled, not disabled, which would drop keyboard focus), and a press sends nothing.
    const { running } = model
    return Card(h, {
      title: "Hello",
      children: [
        h.form.attr("aria-busy", running ? "true" : undefined).on("submit", () =>
          running ? undefined : HelloMessage.SubmittedGreetForm()
        ).children(
          h.label.children(
            "Name",
            h.input.value(model.name).on("input", ({ value }) => HelloMessage.UpdatedName({ name: value }))
          ),
          h.button.attr("aria-disabled", running ? "true" : undefined).children(running ? "Greeting…" : "Greet")
        ),
        // Live regions are always there, so a screen reader is already watching when their text changes.
        h.p.attr("role", "status").children(model.greeting ?? ""),
        h.p.attr("role", "alert").children(model.error ?? "")
      ]
    })
  }
}).pipe(Component.provide(Greet.layer))
