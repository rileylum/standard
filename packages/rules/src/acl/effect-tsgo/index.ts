import { createRequire } from "node:module"
import { Effect, Option, Schema } from "effect"
import type { Engine, EngineFailed, Finding } from "../../findings/index.ts"
import { FileError, Files } from "../../platform/index.ts"
import type { Process, ProcessResult } from "../../platform/index.ts"
import { baseTsconfigFile, failure, relativeTo, wholeProject } from "../engine/index.ts"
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

/** The TypeScript version this package pins, from its own install: the version a project must declare. */
const pinnedTypescript = (): string =>
  Schema.decodeUnknownOption(Schema.Struct({ version: Schema.String }))(createRequire(import.meta.url)("typescript/package.json")).pipe(
    Option.match({ onNone: () => "the version @standard/rules pins", onSome: (manifest) => manifest.version })
  )

/** effect-tsgo prints this (on stdout) when the project has no TypeScript install it can use. */
const NO_TYPESCRIPT = /Unable to discover an installed typescript/u

/** What effect-tsgo said when it printed no JSON: stderr, else stdout, where it writes its own errors. */
const toolMessage = (result: ProcessResult): string => result.stderr.trim() || result.stdout.trim()

/** Why effect-tsgo couldn't run, said as what to do: a missing TypeScript install gets its own message. */
const notRun = (result: ProcessResult, fallback: string): EngineFailed => {
  const said = toolMessage(result)
  if (NO_TYPESCRIPT.test(said)) {
    const version = pinnedTypescript()
    return failed(
      "effect-tsgo can't find TypeScript in this project, so the Effect diagnostics can't run: it uses the project's " +
        `own TypeScript. Declare "typescript": "${version}" in the root package.json's devDependencies and install it ` +
        `(pnpm add -D --save-exact typescript@${version}).`
    )
  }
  return failed(`${fallback}: ${said || "no output"}`)
}

/** Turns the tool's JSON into effect:<name> findings; anything else it prints is EngineFailed. */
export const decode = (result: ProcessResult, root: string): Effect.Effect<ReadonlyArray<Finding>, EngineFailed> => {
  if (result.code !== 0 && result.code !== 1) {
    return Effect.fail(notRun(result, `effect-tsgo exited ${result.code}`))
  }
  return decodeOutput(result.stdout).pipe(
    Effect.mapError((error) =>
      result.stderr.trim() === "" && result.stdout.trim() === ""
        ? failed(`unreadable effect-tsgo output (exit ${result.code}): ${error.message}`)
        : notRun(result, `unreadable effect-tsgo output (exit ${result.code})`)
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

/** @effect/tsgo's schema.json, which lists every Effect diagnostic and its default severity. */
const ruleSchemaFile = (): string =>
  `${createRequire(import.meta.url).resolve("@effect/tsgo/package.json").replace(/package\.json$/, "")}schema.json`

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

const unreadable = (file: string) => (error: { readonly message: string }) => new FileError({ path: file, message: error.message })

/**
 * Every Effect rule's severity under tsconfig/base.json, keyed effect:<rule>: @effect/tsgo's defaults from its
 * schema.json, with the base's diagnosticSeverity overrides. standard:tsconfig-drift keeps a consumer's plugin entry
 * equal to the base's, so these are the severities check reports. The docs-coverage test reads them too.
 */
export const severities: Effect.Effect<ReadonlyMap<string, string>, FileError, Files> = Effect.gen(function*() {
  const files = yield* Files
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
