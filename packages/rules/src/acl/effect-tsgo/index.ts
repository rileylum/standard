import { Effect, Schema } from "effect"
import { type Engine, EngineFailed, type Finding } from "../../findings/index.ts"
import { type PackageBin, Process, type ProcessResult } from "../../platform/index.ts"

const ENGINE = "effect"

/** effect-tsgo's diagnostics, errors and warnings only: suggestions are editor hints, not findings. */
export const command: { readonly bin: PackageBin; readonly args: ReadonlyArray<string> } = {
  bin: { pkg: "@effect/tsgo", bin: "effect-tsgo" },
  args: ["diagnostics", "--project", "tsconfig.json", "--format", "json", "--severity", "error,warning"]
}

export const Diagnostic = Schema.Struct({
  file: Schema.String,
  line: Schema.Int,
  column: Schema.Int,
  severity: Schema.Literals(["error", "warning", "message"]),
  code: Schema.Int,
  name: Schema.NonEmptyString,
  message: Schema.String
})

/** The fields of `effect-tsgo diagnostics --format json` that check reads; others are ignored. */
export const Output = Schema.Struct({
  diagnostics: Schema.Array(Diagnostic),
  summary: Schema.Struct({ errors: Schema.Int, warnings: Schema.Int })
})
export type Output = typeof Output.Type

const decodeOutput = Schema.decodeUnknownEffect(Schema.fromJsonString(Output))

const relative = (file: string, root: string): string => {
  const prefix = root.endsWith("/") ? root : `${root}/`
  return file.startsWith(prefix) ? file.slice(prefix.length) : file
}

const failed = (message: string) => new EngineFailed({ engine: ENGINE, message })

/** Turns the tool's JSON into effect:<name> findings; anything else it prints is EngineFailed. */
export const decode = (result: ProcessResult, root: string): Effect.Effect<ReadonlyArray<Finding>, EngineFailed> => {
  if (result.code !== 0 && result.code !== 1) {
    return Effect.fail(failed(`effect-tsgo exited ${result.code}: ${result.stderr.trim() || result.stdout.trim()}`))
  }
  return decodeOutput(result.stdout).pipe(
    Effect.mapError((error) =>
      failed(`unreadable effect-tsgo output (exit ${result.code}): ${result.stderr.trim() || error.message}`)
    ),
    Effect.map((output) =>
      output.diagnostics.flatMap((diagnostic): ReadonlyArray<Finding> =>
        diagnostic.severity === "message" ? [] : [{
          engine: ENGINE,
          rule: diagnostic.name,
          file: relative(diagnostic.file, root),
          line: diagnostic.line,
          col: diagnostic.column,
          severity: diagnostic.severity,
          message: diagnostic.message
        }]
      )
    )
  )
}

/** Runs the Effect diagnostics on the whole project; like tsc, it never narrows. */
export const make: Effect.Effect<Engine, never, Process> = Effect.gen(function*() {
  const process = yield* Process
  return {
    name: ENGINE,
    run: (ctx) =>
      process.runBin(command.bin, command.args, ctx.root).pipe(
        Effect.mapError((error) => failed(error.message)),
        Effect.flatMap((result) => decode(result, ctx.root))
      )
  }
})
