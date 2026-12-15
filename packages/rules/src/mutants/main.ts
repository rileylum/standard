#!/usr/bin/env node
import { NodeServices } from "@effect/platform-node"
import { Console, Effect, Layer, Runtime, Schema } from "effect"
import manifest from "../../package.json" with { type: "json" }
import { Files, Git, Process } from "../platform/index.ts"
import { cli, outsideTheRepository } from "./index.ts"

/** The mutants command: node dist/mutants/main.js. It only runs cli and exits with its code, 0 or 2. */

/** A non-zero exit: the runtime reads the code from the failure, and cli has already printed why. */
class ExitWith extends Schema.TaggedError<ExitWith>()("ExitWith", { code: Schema.Int }) {
  override get [Runtime.errorExitCode]() {
    return this.code
  }
  override readonly [Runtime.errorReported] = false
}

/**
 * The platform, with git's repository variables and NODE_PATH left out of every command it starts: from a git hook,
 * they would point a git command in the scratch clone, mutants' own or a test's, at the project's repository.
 */
const platform = Layer.mergeAll(Files.layer, Git.layer.pipe(Layer.provideMerge(Process.layerWith(outsideTheRepository))))

/** Waits until stderr has been handed to the system: the runtime exits at once on a 2, which could lose the reason. */
const flushed = Effect.callback<void>((resume) => {
  process.stderr.write("", () => resume(Effect.void))
})

const program = cli(process.argv.slice(2), manifest.version).pipe(
  // A defect is a bug in mutants, so there is no report: the same exit as any other failure to give one.
  Effect.catchDefect((defect) => Console.error(`mutants failed unexpectedly: ${String(defect)}`).pipe(Effect.as(2 as const))),
  Effect.flatMap((code) => code === 0 ? Effect.void : Effect.andThen(flushed, Effect.fail(new ExitWith({ code })))),
  Effect.provide(platform.pipe(Layer.provideMerge(NodeServices.layer)))
)

/**
 * The signals that stop mutants, and the exit code of each (128 and the signal's number). Each interrupts the program,
 * so its finalizers run as on SIGINT: every scope it started is killed and its clones and temporary folders removed.
 * A terminal that closes sends SIGHUP; Ctrl-\ sends SIGQUIT, which would otherwise end Node at once, cleanup and all.
 */
const SIGNALS = { SIGHUP: 129, SIGINT: 130, SIGQUIT: 131, SIGTERM: 143 } as const

const runMain = Runtime.makeRunMain(({ fiber, teardown }) => {
  let signalled: number | undefined
  const handlers = Object.entries(SIGNALS).map(([signal, code]) => {
    const handler = () => {
      signalled ??= code
      fiber.interruptUnsafe(fiber.id)
    }
    process.on(signal, handler)
    return [signal, handler] as const
  })
  fiber.addObserver((exit) => {
    for (const [signal, handler] of handlers) {
      process.removeListener(signal, handler)
    }
    teardown(exit, (code) => {
      if (signalled !== undefined || code !== 0) {
        process.exit(signalled ?? code)
      }
    })
  })
})

runMain(program)
