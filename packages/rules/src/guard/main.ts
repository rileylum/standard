#!/usr/bin/env node
import { text } from "node:stream/consumers"
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Effect, Layer, Runtime, Schema } from "effect"
import { layer as platformLayer } from "../platform/index.ts"
import { GUARD_FAILED_HINT, run } from "./run.ts"

/**
 * The guard's bin: node dist/guard/main.js <claude|codex> <event>, run by the harness hooks with the payload on
 * stdin. It only reads stdin, calls run, writes what run gives back and exits with its code: 0 or 2, never anything
 * else, so the hook's wrapper can treat any other exit as a guard that couldn't run.
 */

/** A non-zero exit: the runtime reads the code from the failure; run's output is already written. */
class ExitWith extends Schema.TaggedError<ExitWith>()("ExitWith", { code: Schema.Int }) {
  override get [Runtime.errorExitCode]() {
    return this.code
  }
  override readonly [Runtime.errorReported] = false
}

const stdin = Effect.promise(() => text(process.stdin))

/** Writes the text and waits until it has been handed to the system, so an exit can't cut it off mid-stream. */
const written = (stream: NodeJS.WriteStream, text: string) =>
  Effect.callback<void>((resume) => {
    stream.write(text, () => resume(Effect.void))
  })

const program = stdin.pipe(
  Effect.flatMap((input) => run(process.argv.slice(2), input)),
  // run blocks on its own defects; this is the last line, should reading stdin or the layer itself die.
  Effect.catchDefect((defect) => Effect.succeed({ stdout: "", stderr: `guard failed: ${String(defect)}\n${GUARD_FAILED_HINT}\n`, code: 2 })),
  Effect.flatMap((output) =>
    Effect.all([written(process.stdout, output.stdout), written(process.stderr, output.stderr)]).pipe(
      Effect.andThen(output.code === 0 ? Effect.void : Effect.fail(new ExitWith({ code: output.code })))
    )
  ),
  Effect.provide(Layer.mergeAll(platformLayer, NodeServices.layer))
)

NodeRuntime.runMain(program)
