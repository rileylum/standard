import { Effect, Schema } from "effect"
import type { Finding } from "../findings/index.ts"

/**
 * standard.json: the context map. Each module names its folder (or, for an entry such as src/main.ts, its one file)
 * and the modules it may use. check turns it into fallow's boundary config on every run.
 */

const MODULE_NAME_RULE = "A module name starts with a letter or digit and uses only letters, digits, '.', '_', '-' " +
  "and '/' ('~' is reserved for generated test zones). Rename the module."

const ModuleName = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/u, {
  message: MODULE_NAME_RULE
})).annotate({
  description: "A module name: letters, digits, '.', '_', '-' and '/'. '~' is reserved for generated test zones."
})

const ModulePath = Schema.String.check(Schema.isPattern(/^(?!(?:.*\/)?\.\.?(?:\/|$))[A-Za-z0-9._@-]+(?:\/[A-Za-z0-9._@-]+)*$/u, {
  message: "A module path is a folder (or one source file) relative to the project root, written like src/billing: " +
    "no globs, no ./ or ../, and no leading or trailing /. Fix the path."
}))
  .annotate({
    description: "The module's folder (or entry file) relative to the project root, e.g. src/billing; no globs, no ./ or ../."
  })

// R12: an entry is one concrete file, so it can't quietly widen to files nobody reviewed.
const EntryFile = Schema.String.check(Schema.isPattern(/^(?!(?:.*\/)?\.\.?(?:\/|$))[A-Za-z0-9._@-]+(?:\/[A-Za-z0-9._@-]+)*$/u, {
  message: "An entry is one file relative to the project root, inside the module's folder, written like " +
    "oxlint/preset.js: no globs (*, ?, {}), no ./ or ../, and no leading or trailing /. List each file on its own."
}))
  .annotate({
    description: "One file a tool loads by path, relative to the project root and inside the module's folder, e.g. oxlint/preset.js; no globs."
  })

const Module = Schema.Struct({
  path: ModulePath,
  mayUse: Schema.Array(ModuleName).annotate({ description: "The modules this module may import." }),
  entries: Schema.optionalKey(
    Schema.Array(EntryFile).annotate({
      description:
        "Files a tool loads by path, so no import reaches them (plugins, scripts, a config): fallow treats them as entry points. Each is one file that exists, not a glob. They are not public: other modules still reach the module only through its index.ts. Adding an entry widens the map."
    })
  )
})
type Module = typeof Module.Type

const StandardMap = Schema.Struct({
  $schema: Schema.optionalKey(Schema.String),
  modules: Schema.Record(ModuleName, Module)
}).annotate({ title: "standard.json", description: "The context map: every module and what it may depend on." })
export type StandardMap = typeof StandardMap.Type

/** standard.json can't be read as a map; check stops (exit 2). */
export class MapInvalid extends Schema.TaggedError<MapInvalid>()("MapInvalid", {
  problems: Schema.Array(Schema.String)
}) {}

/** There is no standard.json at the root; check stops (exit 2). */
export class MapMissing extends Schema.TaggedError<MapMissing>()("MapMissing", { root: Schema.String }) {}

/** The file the map lives in, relative to the consumer root. */
export const MAP_FILE = "standard.json"

// Unknown keys fail, as the shipped JSON Schema says: a misspelt field or a bad module name must not vanish quietly.
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(StandardMap), { onExcessProperty: "error" })

/** A module whose path is a source file (an entry point), not a folder. */
const isFileModule = (module: Module): boolean => /\.[cm]?[jt]sx?$/.test(module.path)

const sortedNames = (map: StandardMap): ReadonlyArray<string> => Object.keys(map.modules).sort()

const inside = (child: string, parent: string): boolean => child.startsWith(`${parent}/`)

const edgeProblems = (name: string, module: Module, declared: ReadonlySet<string>): ReadonlyArray<string> => {
  const problems: Array<string> = []
  const seen = new Set<string>()
  for (const used of module.mayUse) {
    if (used === name) {
      problems.push(`${name} lists itself in mayUse`)
    } else if (!declared.has(used)) {
      problems.push(`${name}.mayUse names ${used}, which is not a declared module`)
    }
    if (seen.has(used)) {
      problems.push(`${name}.mayUse lists ${used} twice`)
    }
    seen.add(used)
  }
  return problems
}

const placementProblems = (name: string, module: Module, other: string, otherModule: Module): ReadonlyArray<string> => [
  ...(otherModule.path === module.path && name < other ? [`${name} and ${other} have the same path ${module.path}`] : []),
  ...(inside(otherModule.path, module.path) ? [`${other} (${otherModule.path}) is inside ${name} (${module.path})`] : [])
]

const entryProblems = (name: string, module: Module): ReadonlyArray<string> =>
  (module.entries ?? []).flatMap((entry) =>
    !isFileModule(module) && inside(entry, module.path) ? [] : [`${name}.entries has ${entry}, which is not inside ${module.path}/`]
  )

const problemsOf = (map: StandardMap): ReadonlyArray<string> => {
  const names = sortedNames(map)
  const declared = new Set(names)
  return names.flatMap((name) => {
    const module = map.modules[name]
    if (module === undefined) {
      return []
    }
    const placement = names.flatMap((other) => {
      const otherModule = map.modules[other]
      return other === name || otherModule === undefined ? [] : placementProblems(name, module, other, otherModule)
    })
    return [...edgeProblems(name, module, declared), ...placement, ...entryProblems(name, module)]
  })
}

/** A Schema issue's path, `["modules"]["billing"]["path"]`, as its segments. */
const segmentsOf = (at: string): ReadonlyArray<string> =>
  [...at.matchAll(/\["((?:[^"\\]|\\.)*)"\]/gu)].map((match) => match[1] ?? "")

/** Schema's message for one issue, said in standard.json's terms: where it is, what's wrong, how to fix it. */
const readable = (message: string): string => {
  const located = /^(?<what>[\s\S]*?)\n\s+at (?<at>\[.*\])$/u.exec(message)?.groups
  if (located?.what === undefined || located.at === undefined) {
    return message === "Expected a valid JSON string" ? "standard.json is not valid JSON. Fix its syntax." : message
  }
  const segments = segmentsOf(located.at)
  const where = segments.join(".")
  switch (located.what) {
    case "Expected no excess property":
      return segments.length === 2 && segments[0] === "modules"
        ? `"${segments[1] ?? ""}" is not a valid module name. ${MODULE_NAME_RULE}`
        : `${where} is not a field standard.json knows. A module has path, mayUse and (optionally) entries; ` +
          "remove the field or fix its spelling."
    case "Missing key":
      return `${where} is missing. Every module needs path and mayUse ("mayUse": [] when it uses nothing).`
    default:
      return `${where}: ${located.what}`
  }
}

/**
 * The entries that name no file in the project (R12), given every file git sees: each is a problem for MapInvalid,
 * since an entry that matches nothing would quietly keep nothing alive.
 */
export const missingEntries = (map: StandardMap, files: ReadonlyArray<string>): ReadonlyArray<string> => {
  const present = new Set(files)
  return sortedNames(map).flatMap((name) =>
    (map.modules[name]?.entries ?? []).flatMap((entry) =>
      present.has(entry)
        ? []
        : [`${name}.entries has ${entry}, which is not a file in the project. An entry names one file that exists; fix the path or remove the entry.`]
    )
  )
}

/** Reads standard.json: its shape by Schema, then every mayUse names a declared module, no self-edges, no nesting. */
export const decode = (json: string): Effect.Effect<StandardMap, MapInvalid> =>
  decodeJson(json).pipe(
    Effect.mapError((error) => new MapInvalid({ problems: [readable(error.message)] })),
    Effect.flatMap((map) => {
      const problems = problemsOf(map)
      return problems.length === 0 ? Effect.succeed(map) : Effect.fail(new MapInvalid({ problems }))
    })
  )

/** One standard:missing-module finding per declared module with no file under its path. */
export const missingModules = (map: StandardMap, files: ReadonlyArray<string>): ReadonlyArray<Finding> =>
  sortedNames(map).flatMap((name): ReadonlyArray<Finding> => {
    const module = map.modules[name]
    if (module === undefined) {
      return []
    }
    const file = isFileModule(module)
    const present = files.some((path) => file ? path === module.path : inside(path, module.path))
    if (present) {
      return []
    }
    const shown = file ? module.path : `${module.path}/`
    return [{
      engine: "standard",
      rule: "missing-module",
      file: MAP_FILE,
      severity: "error",
      message: `${name} is declared but ${shown} does not exist.`,
      fix: `Remove ${name} from standard.json, or restore the ${file ? "file" : "folder"}.`
    }]
  })

/** The files TypeScript can check: .ts, .mts, .cts and declaration files, and JavaScript. TSX/JSX is unsupported-file. */
const TYPEABLE = /\.(?:[cm]?ts|[cm]?js)$/u

/** The module a file belongs to: a file module's own path, or the folder module it lies under. */
const moduleOf = (map: StandardMap, file: string): string | undefined =>
  sortedNames(map).find((name) => {
    const module = map.modules[name]
    return module !== undefined && (isFileModule(module) ? file === module.path : inside(file, module.path))
  })

/**
 * standard:untyped-file (R17) for each TS/JS file in a module that git sees but tsc's own file list (typed, from
 * --showConfig) leaves out: tsc and the Effect diagnostics don't check it, so its type and Effect errors go unseen.
 */
export const untypedFiles = (
  map: StandardMap,
  seen: ReadonlyArray<string>,
  typed: ReadonlyArray<string>
): ReadonlyArray<Finding> => {
  const checked = new Set(typed)
  return seen
    .filter((file) => TYPEABLE.test(file) && !file.split("/").includes("node_modules") && !checked.has(file))
    .flatMap((file) => {
      const name = moduleOf(map, file)
      return name === undefined ? [] : [{ file, name }]
    })
    .sort((a, b) => a.file.localeCompare(b.file))
    .map(({ file, name }): Finding => ({
      engine: "standard",
      rule: "untyped-file",
      file,
      severity: "error",
      message: `${file} is in module ${name}, but tsconfig.json leaves it out, so TypeScript and the Effect ` +
        `diagnostics don't check it.${/\.[cm]?js$/u.test(file) ? " TypeScript takes JavaScript files only with allowJs." : ""}`
    }))
}

/** Every module the given one may use, directly or through others. */
const reachable = (map: StandardMap, from: string): ReadonlySet<string> => {
  const seen = new Set<string>()
  const queue = [...(map.modules[from]?.mayUse ?? [])]
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    if (!seen.has(next)) {
      seen.add(next)
      queue.push(...(map.modules[next]?.mayUse ?? []))
    }
  }
  return seen
}

/** The shortest cycle from start back to start, through the given modules only, as the names along it. */
const cycleFrom = (map: StandardMap, start: string, within: ReadonlySet<string>): ReadonlyArray<string> => {
  const previous = new Map<string, string>()
  const queue = [start]
  for (let at = queue.shift(); at !== undefined; at = queue.shift()) {
    for (const next of [...(map.modules[at]?.mayUse ?? [])].sort()) {
      if (next === start) {
        const path = [at]
        for (let back = previous.get(at); back !== undefined; back = previous.get(back)) {
          path.unshift(back)
        }
        return [...path, start]
      }
      if (within.has(next) && !previous.has(next)) {
        previous.set(next, at)
        queue.push(next)
      }
    }
  }
  return []
}

/**
 * One standard:module-cycle finding per group of modules that may use each other, directly or through others
 * (architecture decision 1: no module cycles). The message walks one cycle from the group's first module by name.
 */
export const moduleCycles = (map: StandardMap): ReadonlyArray<Finding> => {
  const names = sortedNames(map)
  const reach = new Map(names.map((name) => [name, reachable(map, name)]))
  const grouped = new Set<string>()
  return names.flatMap((name): ReadonlyArray<Finding> => {
    if (grouped.has(name) || !reach.get(name)?.has(name)) {
      return []
    }
    const group = new Set(names.filter((other) => reach.get(name)?.has(other) && reach.get(other)?.has(name)))
    for (const member of group) {
      grouped.add(member)
    }
    const cycle = cycleFrom(map, name, group).join(" → ")
    return [{
      engine: "standard",
      rule: "module-cycle",
      file: MAP_FILE,
      severity: "error",
      message: `standard.json lets modules depend on each other in a cycle: ${cycle}. Modules may not form cycles.`
    }]
  })
}

/** The generated zone a module's tests live in, and the one its testing/ helpers live in. */
const TEST_SUFFIX = "~test"
const TESTING_SUFFIX = "~testing"

interface ZoneOwner {
  readonly module: string
  readonly part: "module" | "test" | "testing"
}

/** Which module a generated zone belongs to, and which part of it. */
export const zoneOwner = (zone: string): ZoneOwner =>
  zone.endsWith(TEST_SUFFIX)
    ? { module: zone.slice(0, -TEST_SUFFIX.length), part: "test" }
    : zone.endsWith(TESTING_SUFFIX)
    ? { module: zone.slice(0, -TESTING_SUFFIX.length), part: "testing" }
    : { module: zone, part: "module" }

interface FallowZone {
  readonly name: string
  readonly patterns: ReadonlyArray<string>
  readonly publicFiles?: ReadonlyArray<string>
}

interface FallowRule {
  readonly from: string
  readonly allow: ReadonlyArray<string>
}

interface FallowConfig {
  readonly extends: ReadonlyArray<string>
  readonly entry: ReadonlyArray<string>
  /** Only `!` exceptions, for declared modules under a folder fallow skips by default. */
  readonly ignorePatterns?: ReadonlyArray<string>
  readonly boundaries: {
    readonly zones: ReadonlyArray<FallowZone>
    readonly rules: ReadonlyArray<FallowRule>
    readonly coverage: { readonly requireAllFiles: true }
  }
}

/** The package's fallow base config, as the generated config extends it. */
const BASE_CONFIG = "npm:@standard/rules/fallow/base.json"

/** Where the shared test-support module lives: every module's tests may use it (P15). */
const TEST_SUPPORT_PATH = "test/support"

const testSupportModules = (map: StandardMap): ReadonlyArray<string> =>
  sortedNames(map).filter((name) => map.modules[name]?.path === TEST_SUPPORT_PATH)

/** What one module adds to the generated config. */
interface ModuleConfig {
  readonly entry: ReadonlyArray<string>
  readonly zones: ReadonlyArray<FallowZone>
  readonly rules: ReadonlyArray<FallowRule>
}

const moduleZones = (map: StandardMap, name: string, module: Module): ModuleConfig => {
  if (isFileModule(module)) {
    return {
      entry: [module.path],
      zones: [{ name, patterns: [module.path] }],
      rules: [{ from: name, allow: [...module.mayUse] }]
    }
  }
  const test = `${name}${TEST_SUFFIX}`
  const testing = `${name}${TESTING_SUFFIX}`
  // The test layers of the modules this one may use: its tests substitute them through these.
  const usedTesting = module.mayUse.flatMap((used) => {
    const target = map.modules[used]
    return target === undefined || isFileModule(target) ? [] : [`${used}${TESTING_SUFFIX}`]
  })
  // Tests may also use the public entries of the modules this one may use, and the shared test-support module (P15).
  const support = testSupportModules(map).filter((other) => other !== name)
  return {
    // Tests are entries, and so are the files a tool loads by path, which nothing imports.
    entry: [`${module.path}/**/*.test.ts`, ...(module.entries ?? [])],
    // Test zones come before the module's zone: fallow puts a file in the first zone that matches.
    zones: [
      { name: test, patterns: [`${module.path}/**/*.test.ts`] },
      { name: testing, patterns: [`${module.path}/testing/**`] },
      // Entries are entry points only, never public (R2): other modules still reach the module through its index.ts.
      // A JavaScript module's entry is index.js (oxlint/, whose files Node must load without type stripping).
      { name, patterns: [`${module.path}/**`], publicFiles: [`${module.path}/index.ts`, `${module.path}/index.js`] }
    ],
    // Every zone gets a rule: a zone with none is allow-all in fallow.
    rules: [
      { from: test, allow: [name, testing, ...module.mayUse, ...usedTesting, ...support] },
      { from: testing, allow: [name, ...module.mayUse, ...usedTesting] },
      { from: name, allow: [...module.mayUse] }
    ]
  }
}

/**
 * Folders fallow leaves out of analysis by default (its ignorePatterns defaults that are folders it can lift). A
 * declared module under one would pass every check unseen, so the config brings it back with a `!` exception.
 */
const DEFAULT_IGNORED_FOLDERS: ReadonlySet<string> = new Set(["coverage", "dist", "build"])

const liftedPatterns = (map: StandardMap): ReadonlyArray<string> =>
  sortedNames(map).flatMap((name) => {
    const module = map.modules[name]
    if (module === undefined || !module.path.split("/").some((segment) => DEFAULT_IGNORED_FOLDERS.has(segment))) {
      return []
    }
    return [isFileModule(module) ? `!${module.path}` : `!${module.path}/**`]
  })

/**
 * The fallow config for a map: one zone per module whose public file is its index.ts; per folder module, a test zone
 * (its own index.ts and testing/, the index.ts and testing/ of each module it may use, and the module at test/support)
 * and a testing/ zone (what the module may
 * use, plus their testing/); a rule for every zone; and requireAllFiles. Tests, file modules (such as src/main.ts) and
 * each module's entries are entry points. A module under a folder fallow skips by default (coverage/, dist/, build/)
 * is brought back into the analysis.
 * Modules come in name order, so the output depends only on the map's content.
 */
export const toFallowConfig = (map: StandardMap): FallowConfig => {
  const parts = sortedNames(map).flatMap((name) => {
    const module = map.modules[name]
    return module === undefined ? [] : [moduleZones(map, name, module)]
  })
  const config: FallowConfig = {
    extends: [BASE_CONFIG],
    entry: parts.flatMap((part) => part.entry),
    boundaries: {
      zones: parts.flatMap((part) => part.zones),
      rules: parts.flatMap((part) => part.rules),
      coverage: { requireAllFiles: true }
    }
  }
  const lifted = liftedPatterns(map)
  return lifted.length === 0 ? config : { ...config, ignorePatterns: lifted }
}

/** The same zones with every allow list empty: each cross-zone import is then reported, so it shows a real edge. */
export const toEdgesConfig = (map: StandardMap): FallowConfig => {
  const config = toFallowConfig(map)
  return {
    ...config,
    boundaries: { ...config.boundaries, rules: config.boundaries.rules.map((rule) => ({ from: rule.from, allow: [] })) }
  }
}

/** A config as check writes it: two-space JSON with a final newline. */
export const renderConfig = (config: FallowConfig): string => `${JSON.stringify(config, null, 2)}\n`

/** The JSON Schema editors use for standard.json; P/schema/standard.schema.json holds it. */
export const jsonSchema = (): string => {
  const document = Schema.toJsonSchemaDocument(StandardMap, { onExcessProperty: "error" })
  const file = { $schema: "https://json-schema.org/draft/2020-12/schema", ...document.schema, $defs: document.definitions }
  return `${JSON.stringify(file, null, 2)}\n`
}
