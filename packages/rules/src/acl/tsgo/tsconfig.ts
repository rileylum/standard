import { dirname, isAbsolute, resolve } from "node:path"
import { Effect, Option, Schema } from "effect"
import { TsconfigInvalid, TsconfigMissing, Unsupported } from "../../findings/index.ts"
import type { EngineFailed, Finding, TsconfigReport } from "../../findings/index.ts"
import { Files, Process } from "../../platform/index.ts"
import type { PackageBin } from "../../platform/index.ts"
import { baseTsconfigFile, failure, relativeTo } from "../engine/index.ts"
import { uncheckedJs } from "./checkjs.ts"

/**
 * standard:tsconfig-drift (R10) and the refusal of solution-style configs (R11). tsc --showConfig gives the project's
 * compiler options as tsc resolves them, but not its plugins or what it extends, so those come from reading the
 * extends chain from tsconfig.json.
 */

const CONFIG = "tsconfig.json"
const BASE_SPEC = "@standard/rules/tsconfig/base.json"
const EFFECT_PLUGIN = "@effect/language-service"
const TSC: PackageBin = { pkg: "typescript", bin: "tsc" }

/** The arguments that print the project's config as tsc resolves it. */
export const showConfigArgs: ReadonlyArray<string> = ["-p", CONFIG, "--showConfig"]

/**
 * The arguments that make tsc report what's wrong with the config without type-checking: --showConfig prints a config
 * with an unknown option or a syntax error and exits 0, but --listFilesOnly reports them and exits 1. It still builds
 * the program, so a generateTrace in the config is turned off, as for the type check.
 */
const configErrorArgs: ReadonlyArray<string> = ["-p", CONFIG, "--listFilesOnly", "--pretty", "false", "--generateTrace", "null"]

/** R11's message: one tsconfig.json must hold the project's sources. */
export const SOLUTION_REFUSED = "check needs one tsconfig.json that includes the project's sources; solution-style " +
  "configs with references aren't supported in this version."

/** Type-checking flags: when the base turns one on, a project may not turn it off. */
const STRICT_FLAGS: ReadonlyArray<string> = [
  "strict",
  "exactOptionalPropertyTypes",
  "noUncheckedIndexedAccess",
  "noImplicitOverride",
  "noImplicitReturns",
  "noFallthroughCasesInSwitch"
]

/** What strict turns on: while the base sets strict, none of these may be turned off one by one. */
const STRICT_FAMILY: ReadonlyArray<string> = [
  "alwaysStrict",
  "noImplicitAny",
  "noImplicitThis",
  "strictBindCallApply",
  "strictBuiltinIteratorReturn",
  "strictFunctionTypes",
  "strictNullChecks",
  "strictPropertyInitialization",
  "useUnknownInCatchVariables"
]

const Options = Schema.JsonObject
type Options = Schema.JsonObject

/**
 * The fields of `tsc --showConfig` the check reads. files is the project's own file list after include, exclude and
 * files, as "./src/a.ts": the root files tsc and effect-tsgo check (a file only imported isn't among them, and
 * effect-tsgo doesn't check it).
 */
export const Shown = Schema.Struct({
  compilerOptions: Schema.optionalKey(Options),
  files: Schema.optionalKey(Schema.Array(Schema.String)),
  references: Schema.optionalKey(Schema.Array(Schema.Json))
})
type Shown = typeof Shown.Type

/** The fields of one tsconfig file in the extends chain. */
const ConfigFile = Schema.Struct({
  extends: Schema.optionalKey(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
  compilerOptions: Schema.optionalKey(Options)
})
type ConfigFile = typeof ConfigFile.Type

const decodeShownJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Shown))
const decodeConfigOption = Schema.decodeUnknownOption(Schema.fromJsonString(ConfigFile))
/** A tsconfig file's text as tsc reads it; one that can't be read gives nothing (tsc reports it). */
const decodeConfig = (text: string): ConfigFile => Option.getOrElse(decodeConfigOption(toJson(text)), (): ConfigFile => ({}))

/** Where the JSON string that opens at `at` ends: just past its closing quote. */
const stringEnd = (text: string, at: number): number => {
  let end = at + 1
  while (end < text.length && text[end] !== "\"") {
    end += text[end] === "\\" ? 2 : 1
  }
  return end + 1
}

/** Copies text, calling skip at each position outside a string; skip returns how far to jump, or 0 to copy one char. */
const scan = (text: string, skip: (at: number) => number): string => {
  let out = ""
  let at = 0
  while (at < text.length) {
    if (text[at] === "\"") {
      const end = stringEnd(text, at)
      out += text.slice(at, end)
      at = end
      continue
    }
    const jump = skip(at)
    out += jump === 0 ? text[at] ?? "" : ""
    at += jump === 0 ? 1 : jump
  }
  return out
}

/** tsconfig files are JSON with comments and trailing commas, as tsc reads them; this makes them plain JSON. */
export const toJson = (text: string): string => {
  const uncommented = scan(text, (at) => {
    if (text.startsWith("//", at)) {
      const end = text.indexOf("\n", at)
      return (end === -1 ? text.length : end) - at
    }
    if (text.startsWith("/*", at)) {
      const end = text.indexOf("*/", at + 2)
      return (end === -1 ? text.length : end + 2) - at
    }
    return 0
  })
  return scan(uncommented, (at) => uncommented[at] === "," && /^\s*[}\]]/u.test(uncommented.slice(at + 1)) ? 1 : 0)
}

/** What the project's extends chain gives: whether it reaches the base, and the Effect plugin entry in force. */
export interface Chain {
  readonly extendsBase: boolean
  /** The `@effect/language-service` entries of the plugins list in force: the nearest config that sets plugins wins. */
  readonly effectPlugin: ReadonlyArray<Schema.Json>
}

/** What the package's base config sets. */
export interface Base {
  readonly compilerOptions: Options
  readonly effectPlugin: ReadonlyArray<Schema.Json>
}

const isJsonArray = Schema.is(Schema.Array(Schema.Json))
const isJsonObject = Schema.is(Schema.JsonObject)
const isEffectPlugin = Schema.is(Schema.Struct({ name: Schema.Literal(EFFECT_PLUGIN) }))

const effectEntries = (plugins: Schema.Json | undefined): ReadonlyArray<Schema.Json> =>
  plugins !== undefined && isJsonArray(plugins) ? plugins.filter(isEffectPlugin) : []

const byKey = ([a]: readonly [string, Schema.Json], [b]: readonly [string, Schema.Json]): number => (a < b ? -1 : a > b ? 1 : 0)

/** A JSON value with every object's keys sorted. */
const sortedKeys = (value: Schema.Json): Schema.Json => {
  if (isJsonArray(value)) {
    return value.map(sortedKeys)
  }
  return isJsonObject(value) ? Object.fromEntries(Object.entries(value).sort(byKey).map(([key, inner]) => [key, sortedKeys(inner)])) : value
}

/** A JSON value as text with its keys sorted, so two entries compare by content. */
const canonical = (value: Schema.Json): string => JSON.stringify(sortedKeys(value))

const drifted = (message: string): Finding => ({
  engine: "standard",
  rule: "tsconfig-drift",
  file: CONFIG,
  severity: "error",
  message
})

const weakened = (shown: Options, base: Options): ReadonlyArray<string> => [
  ...STRICT_FLAGS.filter((flag) => base[flag] === true && shown[flag] !== true),
  ...(base["strict"] === true ? STRICT_FAMILY.filter((flag) => shown[flag] === false) : [])
]

/** The standard:tsconfig-drift findings for a project's resolved config and extends chain. */
export const drift = (shown: Shown, chain: Chain, base: Base): ReadonlyArray<Finding> => {
  const options = shown.compilerOptions ?? {}
  const plugin = canonical(chain.effectPlugin)
  return [
    ...(chain.extendsBase ? [] : [
      drifted(`${CONFIG} doesn't extend ${BASE_SPEC}, directly or through the configs it extends, so the standard's compiler settings aren't guaranteed.`)
    ]),
    ...weakened(options, base.compilerOptions).map((flag) =>
      drifted(`${CONFIG} turns off ${flag}, which ${BASE_SPEC} turns on.`)
    ),
    ...(plugin === canonical(base.effectPlugin) ? [] : [
      drifted(
        `${CONFIG}'s ${EFFECT_PLUGIN} plugin entry is ${chain.effectPlugin.length === 0 ? "missing" : plugin}, not ${
          canonical(base.effectPlugin)
        } as in ${BASE_SPEC}, so the Effect diagnostics don't run as the standard sets them.`
      )
    ]),
    ...(options["noCheck"] === true ? [
      drifted(`${CONFIG} sets noCheck, which turns off type checking and the Effect diagnostics. check runs tsc with --noCheck false.`)
    ] : []),
    ...(options["generateTrace"] === undefined ? [] : [
      drifted(`${CONFIG} sets generateTrace, which makes tsc write trace files wherever it points. check runs tsc without it.`)
    ])
  ]
}

/** A solution-style config: references to other projects and no files of its own. */
export const isSolution = (shown: Shown): boolean => (shown.references ?? []).length > 0 && (shown.files ?? []).length === 0

const ancestors = (dir: string): ReadonlyArray<string> => {
  const parent = dirname(dir)
  return parent === dir ? [dir] : [dir, ...ancestors(parent)]
}

/** Where tsc would look for an extends target: a path beside the config, or a package under node_modules. */
const candidates = (from: string, spec: string): ReadonlyArray<string> => {
  if (spec.startsWith(".") || spec.startsWith("/")) {
    const path = resolve(dirname(from), spec)
    return [path, `${path}.json`]
  }
  return ancestors(dirname(from)).flatMap((dir) => {
    const path = `${dir}/node_modules/${spec}`
    return [path, `${path}.json`, `${path}/${CONFIG}`]
  })
}

interface Node {
  readonly path: string
  readonly config: ConfigFile
}

/** The first candidate that can be read as a tsconfig file. */
const locate = (from: string, spec: string): Effect.Effect<Option.Option<Node>, never, Files> =>
  Effect.gen(function*() {
    const files = yield* Files
    for (const path of candidates(from, spec)) {
      const text = yield* files.read(path).pipe(Effect.option)
      if (Option.isSome(text)) {
        return Option.some({ path, config: decodeConfig(text.value) })
      }
    }
    return Option.none()
  })

const isString = Schema.is(Schema.String)

const extendsOf = (config: ConfigFile): ReadonlyArray<string> =>
  config.extends === undefined ? [] : isString(config.extends) ? [config.extends] : config.extends

interface Walked {
  readonly extendsBase: boolean
  /** The plugins list in force at this config, if any config up to here sets one. */
  readonly plugins: Option.Option<Schema.Json>
  /** Every config file read on the way, this one first. */
  readonly paths: ReadonlyArray<string>
}

/**
 * Follows one config's extends, as tsc merges them: a later extends entry overrides an earlier one, and the config's
 * own compilerOptions.plugins replaces any it inherits. A config seen before ends the walk, as a cycle would.
 */
const walk = (node: Node, base: string, seen: ReadonlySet<string>): Effect.Effect<Walked, never, Files> =>
  Effect.gen(function*() {
    const files = yield* Files
    const real = yield* files.realPath(node.path).pipe(Effect.orElseSucceed(() => node.path))
    if (seen.has(real)) {
      return { extendsBase: false, plugins: Option.none(), paths: [] }
    }
    let extendsBase = real === base
    let plugins: Option.Option<Schema.Json> = Option.none()
    const paths = [node.path]
    for (const spec of extendsOf(node.config)) {
      const parent = yield* locate(node.path, spec)
      if (Option.isSome(parent)) {
        const walked = yield* walk(parent.value, base, new Set([...seen, real]))
        extendsBase ||= walked.extendsBase
        plugins = Option.isSome(walked.plugins) ? walked.plugins : plugins
        paths.push(...walked.paths)
      }
    }
    const own = node.config.compilerOptions?.["plugins"]
    return { extendsBase, plugins: own === undefined ? plugins : Option.some(own), paths }
  })

/** The project's extends chain from its tsconfig.json, judged against the package's base config. */
interface Walk {
  readonly chain: Chain
  /** The configs read, relative to the root, that lie under it outside node_modules; tsconfig.json always. */
  readonly configs: ReadonlyArray<string>
}

/** Whether a config path read on the walk is the project's own: under the root, outside node_modules. */
const ownConfig = (root: string) => (path: string): boolean =>
  relativeTo(root, path) !== path && !relativeTo(root, path).split("/").includes("node_modules")

/** The project's extends chain from its tsconfig.json, judged against the package's base config. */
const chainOf = (root: string, base: string): Effect.Effect<Walk, never, Files> =>
  locate(`${root}/${CONFIG}`, `./${CONFIG}`).pipe(
    Effect.flatMap(Option.match({
      onNone: () => Effect.succeed<Walk>({ chain: { extendsBase: false, effectPlugin: [] }, configs: [CONFIG] }),
      onSome: (node) =>
        walk(node, base, new Set()).pipe(
          Effect.map((walked): Walk => ({
            chain: {
              extendsBase: walked.extendsBase,
              effectPlugin: effectEntries(Option.getOrUndefined(walked.plugins))
            },
            configs: [...new Set([CONFIG, ...walked.paths.filter(ownConfig(root)).map((path) => relativeTo(root, path))])]
          }))
        )
    }))
  )

const failed = failure("ts")

/** The package's base config: what it sets, and its Effect plugin entry. */
const readBase = Effect.gen(function*() {
  const files = yield* Files
  const path = yield* files.realPath(baseTsconfigFile())
  const config = decodeConfig(yield* files.read(path))
  const base: Base = {
    compilerOptions: config.compilerOptions ?? {},
    effectPlugin: effectEntries(config.compilerOptions?.["plugins"])
  }
  return { path, base }
}).pipe(Effect.mapError((error) => failed(`cannot read ${BASE_SPEC}: ${error.message}`)))

/** Reads `tsc --showConfig` output; output it can't read is EngineFailed, never a defect. */
export const decodeShown = (stdout: string): Effect.Effect<Shown, EngineFailed> =>
  decodeShownJson(stdout).pipe(Effect.mapError((error) => failed(`unreadable tsc --showConfig output: ${error.message}`)))

/** --showConfig's files, relative to the root: "./src/a.ts" is src/a.ts. */
export const rootFiles = (shown: Shown): ReadonlyArray<string> =>
  (shown.files ?? []).map((file) => file.replace(/^\.\//u, ""))

/** What tsc says is wrong with the config: its output without the list of files it would check. */
const configErrors = (stdout: string, stderr: string): ReadonlyArray<string> =>
  `${stdout}\n${stderr}`.split("\n").map((line) => line.trimEnd()).filter((line) => line.trim() !== "" && !isAbsolute(line.trim()))

/** A config check can't type-check the project through: none at the root, or one tsc reports errors in. */
const unusable = (root: string, listed: { readonly code: number; readonly stdout: string; readonly stderr: string }) =>
  Effect.gen(function*() {
    const files = yield* Files
    if (!(yield* files.exists(`${root}/${CONFIG}`).pipe(Effect.mapError((error) => failed(error.message))))) {
      return yield* new TsconfigMissing({ root })
    }
    if (listed.code !== 0) {
      return yield* new TsconfigInvalid({ errors: configErrors(listed.stdout, listed.stderr) })
    }
  })

type ConfigFailure = EngineFailed | Unsupported | TsconfigMissing | TsconfigInvalid

/**
 * Checks the project's tsconfig.json against the package's base: standard:tsconfig-drift findings, the files tsc
 * takes as the project's own (and the JavaScript ones among them it doesn't type-check), and the configs in its extends
 * chain. It refuses a solution-style config (Unsupported),
 * a missing one (TsconfigMissing) and one tsc reports errors in (TsconfigInvalid), since check can't type-check the
 * project through any of them.
 */
export const checkTsconfig = (root: string): Effect.Effect<TsconfigReport, ConfigFailure, Process | Files> =>
  Effect.gen(function*() {
    const process = yield* Process
    const [result, listed] = yield* Effect.all([
      process.runBin(TSC, showConfigArgs, root),
      process.runBin(TSC, configErrorArgs, root)
    ], { concurrency: 2 }).pipe(Effect.mapError((error) => failed(error.message)))
    const shown = result.code === 0 ? Option.some(yield* decodeShown(result.stdout)) : Option.none<Shown>()
    if (Option.isSome(shown) && isSolution(shown.value)) {
      return yield* new Unsupported({ message: SOLUTION_REFUSED })
    }
    yield* unusable(root, listed)
    const { path, base } = yield* readBase
    const walked = yield* chainOf(root, path)
    const unchecked = yield* Option.match(shown, {
      onNone: () => Effect.succeed([]),
      onSome: (config) => uncheckedJs(root, rootFiles(config), config.compilerOptions?.["checkJs"] === true)
    })
    return {
      findings: Option.match(shown, { onNone: () => [], onSome: (config) => drift(config, walked.chain, base) }),
      files: Option.map(shown, rootFiles),
      unchecked,
      configs: walked.configs
    }
  })
