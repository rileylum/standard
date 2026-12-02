import { Effect, Schema } from "effect"
import type { Finding } from "../findings/index.ts"

/**
 * standard.json: the context map. Each module names its folder (or, for an entry such as src/main.ts, its one file)
 * and the modules it may use. check turns it into fallow's boundary config on every run.
 */

const ModuleName = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/u)).annotate({
  description: "A module name: letters, digits, '.', '_', '-' and '/'. '~' is reserved for generated test zones."
})

const ModulePath = Schema.String.check(Schema.isPattern(/^(?!(?:.*\/)?\.\.?(?:\/|$))[A-Za-z0-9._@-]+(?:\/[A-Za-z0-9._@-]+)*$/u))
  .annotate({
    description: "The module's folder (or entry file) relative to the project root, e.g. src/billing; no globs, no ./ or ../."
  })

export const Module = Schema.Struct({
  path: ModulePath,
  mayUse: Schema.Array(ModuleName).annotate({ description: "The modules this module may import." })
})
export type Module = typeof Module.Type

export const StandardMap = Schema.Struct({
  $schema: Schema.optionalKey(Schema.String),
  modules: Schema.Record(ModuleName, Module)
}).annotate({ title: "standard.json", description: "The context map: every module and what it may depend on." })
export type StandardMap = typeof StandardMap.Type

/** standard.json can't be read as a map; check stops (exit 2). */
export class MapInvalid extends Schema.TaggedError<MapInvalid>()("MapInvalid", {
  problems: Schema.Array(Schema.String)
}) {}

/** The file the map lives in, relative to the consumer root. */
export const MAP_FILE = "standard.json"

// Unknown keys fail, as the shipped JSON Schema says: a misspelt field or a bad module name must not vanish quietly.
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(StandardMap), { onExcessProperty: "error" })

/** A module whose path is a source file (an entry point), not a folder. */
export const isFileModule = (module: Module): boolean => /\.[cm]?[jt]sx?$/.test(module.path)

const sortedNames = (map: StandardMap): ReadonlyArray<string> => Object.keys(map.modules).sort()

const inside = (child: string, parent: string): boolean => child.startsWith(`${parent}/`)

const problemsOf = (map: StandardMap): ReadonlyArray<string> => {
  const names = sortedNames(map)
  const declared = new Set(names)
  const problems: Array<string> = []
  for (const name of names) {
    const module = map.modules[name]
    if (module === undefined) continue
    const seen = new Set<string>()
    for (const used of module.mayUse) {
      if (used === name) problems.push(`${name} lists itself in mayUse`)
      else if (!declared.has(used)) problems.push(`${name}.mayUse names ${used}, which is not a declared module`)
      if (seen.has(used)) problems.push(`${name}.mayUse lists ${used} twice`)
      seen.add(used)
    }
    for (const other of names) {
      const otherModule = map.modules[other]
      if (other === name || otherModule === undefined) continue
      if (otherModule.path === module.path && name < other) {
        problems.push(`${name} and ${other} have the same path ${module.path}`)
      }
      if (inside(otherModule.path, module.path)) problems.push(`${other} (${otherModule.path}) is inside ${name} (${module.path})`)
    }
  }
  return problems
}

/** Reads standard.json: its shape by Schema, then every mayUse names a declared module, no self-edges, no nesting. */
export const decode = (json: string): Effect.Effect<StandardMap, MapInvalid> =>
  decodeJson(json).pipe(
    Effect.mapError((error) => new MapInvalid({ problems: [error.message] })),
    Effect.flatMap((map) => {
      const problems = problemsOf(map)
      return problems.length === 0 ? Effect.succeed(map) : Effect.fail(new MapInvalid({ problems }))
    })
  )

/** One standard:missing-module finding per declared module with no file under its path. */
export const missingModules = (map: StandardMap, files: ReadonlyArray<string>): ReadonlyArray<Finding> =>
  sortedNames(map).flatMap((name): ReadonlyArray<Finding> => {
    const module = map.modules[name]
    if (module === undefined) return []
    const file = isFileModule(module)
    const present = files.some((path) => file ? path === module.path : inside(path, module.path))
    if (present) return []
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

/** The generated zone a module's tests live in, and the one its testing/ helpers live in. */
export const TEST_SUFFIX = "~test"
export const TESTING_SUFFIX = "~testing"

export interface ZoneOwner {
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

export interface FallowZone {
  readonly name: string
  readonly patterns: ReadonlyArray<string>
  readonly publicFiles?: ReadonlyArray<string>
}

export interface FallowRule {
  readonly from: string
  readonly allow: ReadonlyArray<string>
}

export interface FallowConfig {
  readonly extends: ReadonlyArray<string>
  readonly entry: ReadonlyArray<string>
  readonly boundaries: {
    readonly zones: ReadonlyArray<FallowZone>
    readonly rules: ReadonlyArray<FallowRule>
    readonly coverage: { readonly requireAllFiles: true }
  }
}

/** The package's fallow base config, as the generated config extends it. */
export const BASE_CONFIG = "npm:@standard/rules/fallow/base.json"

/** Where the shared test-support module lives: every module's tests may use it (P15). */
export const TEST_SUPPORT_PATH = "test/support"

const testSupportModules = (map: StandardMap): ReadonlyArray<string> =>
  sortedNames(map).filter((name) => map.modules[name]?.path === TEST_SUPPORT_PATH)

const moduleZones = (map: StandardMap, name: string, module: Module): {
  readonly entry: string
  readonly zones: ReadonlyArray<FallowZone>
  readonly rules: ReadonlyArray<FallowRule>
} => {
  if (isFileModule(module)) {
    return {
      entry: module.path,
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
    entry: `${module.path}/**/*.test.ts`,
    // Test zones come before the module's zone: fallow puts a file in the first zone that matches.
    zones: [
      { name: test, patterns: [`${module.path}/**/*.test.ts`] },
      { name: testing, patterns: [`${module.path}/testing/**`] },
      { name, patterns: [`${module.path}/**`], publicFiles: [`${module.path}/index.ts`] }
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
 * The fallow config for a map: one zone per module whose public file is its index.ts; per folder module, a test zone
 * (its own index.ts and testing/, the index.ts and testing/ of each module it may use, and the module at test/support)
 * and a testing/ zone (what the module may
 * use, plus their testing/); a rule for every zone; and requireAllFiles. Tests and file modules (such as src/main.ts)
 * are entry points.
 * Modules come in name order, so the output depends only on the map's content.
 */
export const toFallowConfig = (map: StandardMap): FallowConfig => {
  const parts = sortedNames(map).flatMap((name) => {
    const module = map.modules[name]
    return module === undefined ? [] : [moduleZones(map, name, module)]
  })
  return {
    extends: [BASE_CONFIG],
    entry: parts.map((part) => part.entry),
    boundaries: {
      zones: parts.flatMap((part) => part.zones),
      rules: parts.flatMap((part) => part.rules),
      coverage: { requireAllFiles: true }
    }
  }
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
