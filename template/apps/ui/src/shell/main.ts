import { Effect, Layer } from "effect"
import { BrowserHost } from "effect/ui/html"
import { Hello } from "../hello/index.ts"
import { HelloClient } from "../platform/index.ts"

/** The browser entry: mounts Hello on #app and provides only platform Layers. */
const Main = Layer.suspend(() =>
  Layer.unwrap(Effect.gen(function*() {
    const root = document.getElementById("app")
    if (root === null) {
      return yield* Effect.die(new Error("index.html has no #app"))
    }
    return BrowserHost.mount(Hello, {}, root)
  }))
).pipe(Layer.provide(HelloClient.layer))

Layer.launch(Main).pipe(Effect.runFork)
