import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { Effect, Schema } from "effect"
import { placeOf, worktreeGlob } from "../../findings/index.ts"
import type { EngineFailed, OxlintFunction } from "../../findings/index.ts"
import { Files, Process } from "../../platform/index.ts"
import type { ProcessResult } from "../../platform/index.ts"
import { ignorePath, presetPath } from "../../../oxlint/index.js"
import { failure, relativeTo } from "../engine/index.ts"

/**
 * check's two runs of oxlint: what they share, then the complexity reading. The lint itself is in index.ts, which
 * exports the reading too, so what it shares with the lint can't be there: the two files would import each other.
 */

export const ENGINE = "oxlint"

export const failed = failure(ENGINE)

const require = createRequire(import.meta.url)

/**
 * How check runs oxlint: this package's oxlint, with OXLINT_TSGOLINT_PATH pointing at this package's
 * oxlint-tsgolint, because oxlint looks for tsgolint in the project and a consumer doesn't install it.
 * Process.run takes no environment, so the variable goes through `env`.
 */
interface Command {
  readonly cmd: string
  readonly prefix: ReadonlyArray<string>
}

const BinField = Schema.Union([Schema.String, Schema.Record(Schema.String, Schema.String)])
const decodeManifest = Schema.decodeUnknownSync(Schema.Struct({ bin: BinField }))
export const isString = Schema.is(Schema.String)

/** The script a dependency of this package ships as `bin`, resolved through its package.json. */
const binPath = (pkg: string, bin: string): string => {
  const manifestPath = require.resolve(`${pkg}/package.json`)
  const manifest = decodeManifest(require(manifestPath))
  const entry = isString(manifest.bin) ? manifest.bin : manifest.bin[bin]
  if (entry === undefined) {
    throw new Error(`${pkg} has no bin named ${bin}`)
  }
  return join(dirname(manifestPath), entry)
}

/** Resolves the command from this package's own install; throws when a dependency is missing. */
export const resolveCommand = (): Command => ({
  cmd: "env",
  prefix: [`OXLINT_TSGOLINT_PATH=${binPath("oxlint-tsgolint", "tsgolint")}`, process.execPath, binPath("oxlint", "oxlint")]
})

/** Runs oxlint in root with the given arguments. */
export const runOxlint = (
  process: Process["Service"],
  args: ReadonlyArray<string>,
  root: string
): Effect.Effect<ProcessResult, EngineFailed> =>
  Effect.try({ try: resolveCommand, catch: (error) => failed(`cannot resolve oxlint: ${String(error)}`) }).pipe(
    Effect.flatMap((command) =>
      process.run(command.cmd, [...command.prefix, ...args], root).pipe(Effect.mapError((error) => failed(error.message)))
    )
  )

/**
 * The arguments that run a config on the whole project, with JSON output. --ignore-path replaces the project's
 * .eslintignore with the package's empty one, so a committed ignore file can't take files out of the run. Each worktree
 * folder under the root (relative to it) gets an --ignore-pattern: a worktree is another checkout, not part of the
 * project.
 */
export const projectArgs = (config: string, worktrees: ReadonlyArray<string>): ReadonlyArray<string> => [
  "-c",
  config,
  "-f",
  "json",
  "--ignore-path",
  ignorePath,
  ...worktrees.flatMap((folder) => ["--ignore-pattern", worktreeGlob(folder)])
]

const Span = Schema.Struct({ line: Schema.Int, column: Schema.Int })

const Diagnostic = Schema.Struct({
  message: Schema.String,
  /** `plugin(rule)`; absent for parse errors. */
  code: Schema.optionalKey(Schema.String),
  severity: Schema.Literals(["error", "warning"]),
  url: Schema.optionalKey(Schema.String),
  help: Schema.optionalKey(Schema.String),
  filename: Schema.NonEmptyString,
  labels: Schema.Array(Schema.Struct({ span: Span }))
})
export type Diagnostic = typeof Diagnostic.Type

/** The fields of `oxlint -f json` that check reads; others are ignored. */
export const Output = Schema.Struct({ diagnostics: Schema.Array(Diagnostic) })

const decodeOutput = Schema.decodeUnknownEffect(Schema.fromJsonString(Output))

/** oxlint prints this instead of JSON when none of the given paths is lintable. */
const NO_FILES = "No files found to lint."

/** The diagnostics in oxlint's JSON; exits 0 and 1 carry it, and anything else it prints is EngineFailed. */
export const decodeDiagnostics = (result: ProcessResult): Effect.Effect<ReadonlyArray<Diagnostic>, EngineFailed> => {
  if (result.code !== 0 && result.code !== 1) {
    return Effect.fail(failed(`oxlint exited ${result.code}: ${result.stderr.trim() || result.stdout.trim()}`))
  }
  if (result.stdout.startsWith(NO_FILES)) {
    return Effect.succeed([])
  }
  return decodeOutput(result.stdout).pipe(
    Effect.mapError((error) =>
      failed(`unreadable oxlint output (exit ${result.code}): ${result.stderr.trim() || result.stdout.trim() || error.message}`)
    ),
    Effect.map((output) => output.diagnostics)
  )
}

/**
 * The complexity reading's config: oxlint's own complexity rule with a limit of 0, which every function is over, and
 * the package's NPath rule, which reports every function, with its name. Every other rule is off. The preset can't give
 * the numbers: it reports only the functions over its limit, and leaves the NPath rule out.
 */
const NUMBERS_CONFIG = JSON.stringify({
  plugins: [],
  categories: { correctness: "off" },
  jsPlugins: [{ name: "standard", specifier: join(dirname(presetPath), "plugins/standard/index.js") }],
  rules: { complexity: ["warn", { max: 0 }], "standard/npath": "warn" }
})

/** One of the reading's two rules, as a diagnostic names it. */
interface NumberRule {
  readonly name: string
  readonly code: string
  /** Where the message holds the number, and after it the function's name if the rule gives one. */
  readonly message: RegExp
}

const COMPLEXITY: NumberRule = {
  name: "complexity",
  code: "eslint(complexity)",
  message: / has a complexity of (\d+)\. Maximum allowed is 0\.$/u
}
/** The name is the rest of the message, whatever is in it. A title can hold a line separator, hence the `s`. */
const NPATH: NumberRule = { name: "npath", code: "standard(npath)", message: /^npath (\d+) (.+)$/su }

/** Whether a diagnostic is for a class field's value, which oxlint's complexity rule reports whatever the value is. */
const isFieldValue = ({ message }: Diagnostic): boolean => message.startsWith("class field initializer has ")

/**
 * Where a rule reports a function, and the number and the name it gives; the name is null for a rule that gives none. A
 * message that can't be read fails the reading: oxlint may have changed its wording, and a list of nulls would hide that.
 */
const numbersOf = (rule: NumberRule, diagnostics: ReadonlyArray<Diagnostic>, root: string) =>
  Effect.forEach(diagnostics.filter(({ code }) => code === rule.code), ({ filename, labels: [label], message }) => {
    const [, value, name = null] = rule.message.exec(message) ?? []
    return label === undefined || value === undefined
      ? Effect.fail(failed(`unreadable oxlint ${rule.name} message: ${message}`))
      : Effect.succeed({
        file: relativeTo(root, filename),
        line: label.span.line,
        col: label.span.column,
        value: Number(value),
        name
      })
  })

/**
 * Reads the reading's output: each place oxlint's complexity rule reports, once, with the NPath and the name reported
 * there. oxlint reports a class field that holds a function twice at one place, the field's value and the function; the
 * function's numbers are the ones to keep, so it comes last.
 */
export const decodeNumbers = (result: ProcessResult, root: string): Effect.Effect<ReadonlyArray<OxlintFunction>, EngineFailed> =>
  Effect.gen(function*() {
    const diagnostics = yield* decodeDiagnostics(result)
    const functionsLast = [...diagnostics.filter(isFieldValue), ...diagnostics.filter((one) => !isFieldValue(one))]
    const complexities = yield* numbersOf(COMPLEXITY, functionsLast, root)
    const npaths = new Map((yield* numbersOf(NPATH, diagnostics, root)).map((one) => [placeOf(one), one]))
    const places = new Map(complexities.map((one) => [placeOf(one), one]))
    return [...places].map(([place, { col, file, line, value }]) => {
      const npath = npaths.get(place)
      return { file, line, col, name: npath?.name ?? null, cyclomatic: value, npath: npath?.value ?? null }
    })
  })

/**
 * The name, cyclomatic count and NPath of every function oxlint finds in the project at root, for check --complexity. The
 * config goes to a temporary folder, so that the project's tree doesn't change; node_modules is left out by argument,
 * because a pattern in that config would be read from its own folder, and not every project's git ignores it.
 */
export const cyclomaticAndNpath = (
  root: string,
  worktrees: ReadonlyArray<string>
): Effect.Effect<ReadonlyArray<OxlintFunction>, EngineFailed, Process | Files> =>
  Effect.gen(function*() {
    const process = yield* Process
    const files = yield* Files
    const config = yield* files.tempDirectory.pipe(
      Effect.map((folder) => `${folder}/oxlint.json`),
      Effect.tap((file) => files.write(file, NUMBERS_CONFIG)),
      Effect.mapError((error) => failed(error.message))
    )
    const args = [...projectArgs(config, worktrees), "--ignore-pattern", "**/node_modules/**"]
    return yield* decodeNumbers(yield* runOxlint(process, args, root), root)
  }).pipe(Effect.scoped)
