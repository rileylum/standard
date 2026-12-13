#!/usr/bin/env node
import { fileURLToPath } from "node:url"
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Config, Console, Effect, Layer, Option, Runtime, Schema } from "effect"
import manifest from "../package.json" with { type: "json" }
import { make as effectTsgo, severities as effectSeverities } from "./acl/effect-tsgo/index.ts"
import { functionComplexity, make as fallow } from "./acl/fallow/index.ts"
import { cyclomaticAndNpath, make as oxlint } from "./acl/oxlint/index.ts"
import { checkTsconfig, make as tsgo } from "./acl/tsgo/index.ts"
import { run as runCheck } from "./cli/index.ts"
import type { StandardMap } from "./map/index.ts"
import { layer as platformLayer } from "./platform/index.ts"

/** This package's folder: main.ts runs as dist/main.js, and both sit one level below it. */
const packageDir = fileURLToPath(new URL("..", import.meta.url))

const engines = (map: StandardMap) => Effect.all([tsgo, effectTsgo, oxlint, fallow(map)])

/** CI set to anything but "", "0" or "false" turns the growth check on by default. */
const ci = Config.String("CI").pipe(
  Config.option,
  Config.map(Option.exists((value) => value !== "" && value !== "0" && value.toLowerCase() !== "false"))
)

/** A non-zero exit: the runtime reads the code from the failure, and check has already printed why. */
class ExitWith extends Schema.TaggedError<ExitWith>()("ExitWith", { code: Schema.Int }) {
  override get [Runtime.errorExitCode]() {
    return this.code
  }
  override readonly [Runtime.errorReported] = false
}

const run = Effect.gen(function*() {
  return yield* runCheck(process.argv.slice(2), {
    engines,
    tsconfig: checkTsconfig,
    complexity: functionComplexity(cyclomaticAndNpath),
    docsDir: `${packageDir}docs`,
    displayDir: "node_modules/@standard/rules/docs",
    version: manifest.version,
    typescript: manifest.dependencies.typescript,
    effectSeverities,
    ci: yield* ci
  })
})

/**
 * Waits until everything written to the stream so far has been handed to the system. Output to a pipe is written
 * asynchronously, and the runtime exits at once on a non-zero code, which would cut the findings off mid-stream.
 */
const flushed = (stream: NodeJS.WriteStream) =>
  Effect.callback<void>((resume) => {
    stream.write("", () => resume(Effect.void))
  })

const program = run.pipe(
  // A defect is a bug in check, not a verdict on the project: it stops check like any other failure.
  Effect.catchDefect((defect) => Console.error(`check failed unexpectedly: ${String(defect)}`).pipe(Effect.as(2))),
  Effect.flatMap((code) =>
    code === 0
      ? Effect.void
      : Effect.all([flushed(process.stdout), flushed(process.stderr)]).pipe(Effect.andThen(Effect.fail(new ExitWith({ code }))))
  ),
  Effect.provide(Layer.mergeAll(platformLayer, NodeServices.layer))
)

NodeRuntime.runMain(program)
