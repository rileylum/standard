import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { Effect, Schema } from "effect"
import type { Engine, EngineFailed, Finding } from "../../findings/index.ts"
import { FileError, Files } from "../../platform/index.ts"
import type { Process, ProcessResult } from "../../platform/index.ts"
import { failure, relativeTo, wholeProject } from "../engine/index.ts"
import type { ToolCommand } from "../engine/index.ts"

const ENGINE = "effect"

/** effect-tsgo's diagnostics, errors and warnings only: suggestions are editor hints, not findings. */
export const command: ToolCommand = {
  bin: { pkg: "@effect/tsgo", bin: "effect-tsgo" },
  args: ["diagnostics", "--project", "tsconfig.json", "--format", "json", "--severity", "error,warning"]
}

const Diagnostic = Schema.Struct({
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
type Output = typeof Output.Type

const decodeOutput = Schema.decodeUnknownEffect(Schema.fromJsonString(Output))

const failed = failure(ENGINE)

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
          file: relativeTo(root, diagnostic.file),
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
export const make: Effect.Effect<Engine, never, Process> = wholeProject(ENGINE, command, decode)

/**
 * @effect/tsgo's schema.json, which lists every Effect diagnostic and its default severity: the docs-coverage test
 * reads it to know which effect:<rule> ids check can report.
 */
export const ruleSchemaFile = (): string =>
  `${createRequire(import.meta.url).resolve("@effect/tsgo/package.json").replace(/package\.json$/, "")}schema.json`

/** This package's tsconfig/base.json, which every consumer extends; it sets the Effect plugin's severities. */
const baseTsconfigFile = (): string => fileURLToPath(new URL("../../../tsconfig/base.json", import.meta.url))

const RuleDefaults = Schema.Struct({
  definitions: Schema.Struct({
    effectLanguageServicePluginDiagnosticSeverityDefinition: Schema.Struct({
      properties: Schema.Record(Schema.String, Schema.Struct({ default: Schema.String }))
    })
  })
})
const BaseTsconfig = Schema.Struct({
  compilerOptions: Schema.Struct({
    plugins: Schema.Array(Schema.Struct({ name: Schema.String, diagnosticSeverity: Schema.Record(Schema.String, Schema.String) }))
  })
})
const decodeDefaults = Schema.decodeUnknownEffect(Schema.fromJsonString(RuleDefaults))
const decodeBase = Schema.decodeUnknownEffect(Schema.fromJsonString(BaseTsconfig))

/**
 * Every Effect rule's severity under tsconfig/base.json, keyed effect:<rule>: @effect/tsgo's defaults from its
 * schema.json, with the base's diagnosticSeverity overrides. standard:tsconfig-drift keeps a consumer's plugin entry
 * equal to the base's, so these are the severities check reports.
 */
export const severities: Effect.Effect<ReadonlyMap<string, string>, FileError, Files> = Effect.gen(function*() {
  const files = yield* Files
  const unreadable = (file: string) => (error: { readonly message: string }) => new FileError({ path: file, message: error.message })
  const defaults = yield* decodeDefaults(yield* files.read(ruleSchemaFile())).pipe(Effect.mapError(unreadable(ruleSchemaFile())))
  const base = yield* decodeBase(yield* files.read(baseTsconfigFile())).pipe(Effect.mapError(unreadable(baseTsconfigFile())))
  const plugin = base.compilerOptions.plugins.find((entry) => entry.name === "@effect/language-service")
  const merged = {
    ...Object.fromEntries(
      Object.entries(defaults.definitions.effectLanguageServicePluginDiagnosticSeverityDefinition.properties)
        .map(([rule, { default: severity }]) => [rule, severity])
    ),
    ...plugin?.diagnosticSeverity
  }
  return new Map(Object.entries(merged).map(([rule, severity]) => [`${ENGINE}:${rule}`, severity]))
})
