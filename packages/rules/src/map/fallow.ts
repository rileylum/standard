import { worktreeGlob } from "../findings/index.ts"
import { isFileModule, sortedNames } from "./schema.ts"
import type { Module, StandardMap } from "./schema.ts"

/**
 * The fallow config check generates from standard.json on every run: a zone per module, test zones, a rule for every
 * zone, and requireAllFiles.
 */

/** The generated zone a module's tests live in, and the one its testing/ helpers live in. */
const TEST_SUFFIX = "~test"
const TESTING_SUFFIX = "~testing"

/**
 * The generated zone of the exempt tool configs (P12). '~' can't start a module name, so no mayUse can name it: no
 * module may import a config, and its rule allows nothing, so a config may import no module (packages from npm stay
 * allowed: boundaries only see project files).
 */
const TOOL_CONFIGS_ZONE = "~tool-configs"

interface ZoneOwner {
  readonly module: string
  readonly part: "module" | "test" | "testing" | "config"
}

/** Which module a generated zone belongs to, and which part of it; the tool-config zone belongs to no module. */
export const zoneOwner = (zone: string): ZoneOwner =>
  zone === TOOL_CONFIGS_ZONE
    ? { module: zone, part: "config" }
    : zone.endsWith(TEST_SUFFIX)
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
    readonly coverage: { readonly requireAllFiles: true; readonly allowUnmatched: ReadonlyArray<string> }
  }
}

/** The package's fallow base config, as the generated config extends it. */
const BASE_CONFIG = "npm:@standard/rules/fallow/base.json"

/**
 * A module's test files: Vitest's default names (*.test.* and *.spec.*) with every extension check type-checks. A test
 * named either way is in the module's test zone, so it reaches the module only through its index.ts.
 */
const testFiles = (path: string): string => `${path}/**/*.{test,spec}.{ts,mts,cts,js,mjs,cjs}`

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
    entry: [testFiles(module.path), ...(module.entries ?? [])],
    // Test zones come before the module's zone: fallow puts a file in the first zone that matches.
    zones: [
      { name: test, patterns: [testFiles(module.path)] },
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
 * Tool configs at the project root (vitest.config.ts, vite.config.ts and so on) belong to no module, and need none:
 * they may stay out of every zone. A single * stays within one path segment, so a config in a subfolder still must be
 * in a module.
 */
const ROOT_CONFIGS: ReadonlyArray<string> = ["*.config.{ts,mts,cts,js,mjs,cjs}"]

/**
 * The same exemption at the root of each workspace package (apps/ui/vite.config.ts): each root gets its own pattern, so
 * a config deeper in the package (apps/ui/tools/x.config.ts) still must be in a module. No ** is emitted.
 */
const packageConfigs = (packageRoots: ReadonlyArray<string>): ReadonlyArray<string> =>
  [...new Set(packageRoots)].sort().map((root) => `${root}/${ROOT_CONFIGS[0]}`)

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
 * is brought back into the analysis. Tool configs at the root, and at the root of each of packageRoots (the workspace
 * packages' folders, relative to the root), are exempt from requireAllFiles, and sit in the tool-config zone, after
 * every module's zones (so a module whose folder holds a config keeps it), whose rule allows nothing. Each folder of
 * worktrees (the linked worktrees under the root, relative to it) is in ignorePatterns, after the lifted folders.
 * Modules and roots come in name order, so the output depends only on the map's content and the roots.
 */
export const toFallowConfig = (
  map: StandardMap,
  packageRoots: ReadonlyArray<string> = [],
  worktrees: ReadonlyArray<string> = []
): FallowConfig => {
  const parts = sortedNames(map).flatMap((name) => {
    const module = map.modules[name]
    return module === undefined ? [] : [moduleZones(map, name, module)]
  })
  const configs = [...ROOT_CONFIGS, ...packageConfigs(packageRoots)]
  const config: FallowConfig = {
    extends: [BASE_CONFIG],
    entry: parts.flatMap((part) => part.entry),
    boundaries: {
      zones: [...parts.flatMap((part) => part.zones), { name: TOOL_CONFIGS_ZONE, patterns: configs }],
      rules: [...parts.flatMap((part) => part.rules), { from: TOOL_CONFIGS_ZONE, allow: [] }],
      coverage: { requireAllFiles: true, allowUnmatched: configs }
    }
  }
  const ignored = [...liftedPatterns(map), ...worktrees.map(worktreeGlob)]
  return ignored.length === 0 ? config : { ...config, ignorePatterns: ignored }
}

/**
 * The same zones with every allow list empty: each cross-zone import is then reported, so it shows a real edge. The
 * worktrees' folders are left out as in toFallowConfig.
 */
export const toEdgesConfig = (map: StandardMap, worktrees: ReadonlyArray<string> = []): FallowConfig => {
  const config = toFallowConfig(map, [], worktrees)
  return {
    ...config,
    boundaries: { ...config.boundaries, rules: config.boundaries.rules.map((rule) => ({ from: rule.from, allow: [] })) }
  }
}

/** A config as check writes it: two-space JSON with a final newline. */
export const renderConfig = (config: FallowConfig): string => `${JSON.stringify(config, null, 2)}\n`
