import { Effect, Schema } from "effect"
import type { Finding } from "../findings/index.ts"
import { mapProblems, schemaProblems } from "./problems.ts"
import { inside, isFileModule, sortedNames, StandardMap } from "./schema.ts"

export { renderConfig, toEdgesConfig, toFallowConfig, zoneOwner } from "./fallow.ts"
export { missingEntries } from "./problems.ts"
export { narrows } from "./narrows.ts"
export type { StandardMap } from "./schema.ts"

/**
 * standard.json: the context map. Each module names its folder (or, for an entry such as src/main.ts, its one file)
 * and the modules it may use. check turns it into fallow's boundary config on every run.
 */

/** standard.json can't be read as a map; check stops (exit 2). */
export class MapInvalid extends Schema.TaggedError<MapInvalid>()("MapInvalid", {
  problems: Schema.Array(Schema.String)
}) {}

/** There is no standard.json at the root; check stops (exit 2). */
export class MapMissing extends Schema.TaggedError<MapMissing>()("MapMissing", { root: Schema.String }) {}

/** The file the map lives in, relative to the consumer root. */
export const MAP_FILE = "standard.json"

// Unknown keys fail, as the shipped JSON Schema says: a misspelt field or a bad module name must not vanish quietly.
// Every issue is reported, so one run lists all of a map's mistakes.
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(StandardMap), { onExcessProperty: "error", errors: "all" })

/** Reads standard.json: its shape by Schema, then every mayUse names a declared module, no self-edges, no nesting. */
export const decode = (json: string): Effect.Effect<StandardMap, MapInvalid> =>
  decodeJson(json).pipe(
    Effect.mapError((error) => new MapInvalid({ problems: schemaProblems(error.message) })),
    Effect.flatMap((map) => {
      const problems = mapProblems(map)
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

const JAVASCRIPT = /\.[cm]?js$/u

/** Whether the file lies in a folder its module marks as vendored: copied from upstream, and not type-checked. */
const isVendored = (map: StandardMap, name: string, file: string): boolean =>
  (map.modules[name]?.vendored ?? []).some((folder) => inside(file, folder))

/** Why tsc and the Effect diagnostics don't check the file, and what makes them. */
const untypedMessage = (file: string, name: string, unchecked: ReadonlySet<string>): string => {
  if (unchecked.has(file)) {
    return `${file} is in module ${name}. tsconfig.json takes it, but TypeScript type-checks JavaScript only with ` +
      `checkJs, so TypeScript and the Effect diagnostics don't check it. Set "checkJs": true in tsconfig.json, or ` +
      "start the file with // @ts-check."
  }
  return `${file} is in module ${name}, but tsconfig.json leaves it out, so TypeScript and the Effect diagnostics ` +
    `don't check it.${JAVASCRIPT.test(file) ? " TypeScript type-checks JavaScript files only with allowJs and checkJs." : ""}`
}

/**
 * standard:untyped-file (R17, R20) for each TS/JS file in a module that git sees but tsc doesn't check: one tsc's own
 * file list (typed, from --showConfig) leaves out, or a JavaScript file it takes but doesn't type-check (unchecked: no
 * checkJs, no // @ts-check). tsc and the Effect diagnostics don't check it, so its type and Effect errors go unseen.
 * A file in a folder its module marks as vendored is exempt (docs/adr/vendored-code.md).
 */
export const untypedFiles = (
  map: StandardMap,
  seen: ReadonlyArray<string>,
  typed: ReadonlyArray<string>,
  unchecked: ReadonlyArray<string> = []
): ReadonlyArray<Finding> => {
  const notChecked = new Set(unchecked)
  const checked = new Set(typed.filter((file) => !notChecked.has(file)))
  return seen
    .filter((file) => TYPEABLE.test(file) && !file.split("/").includes("node_modules") && !checked.has(file))
    .flatMap((file) => {
      const name = moduleOf(map, file)
      return name === undefined || isVendored(map, name, file) ? [] : [{ file, name }]
    })
    .sort((a, b) => a.file.localeCompare(b.file))
    .map(({ file, name }): Finding => ({
      engine: "standard",
      rule: "untyped-file",
      file,
      severity: "error",
      message: untypedMessage(file, name, notChecked)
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

/** The JSON Schema editors use for standard.json; P/schema/standard.schema.json holds it. */
export const jsonSchema = (): string => {
  const document = Schema.toJsonSchemaDocument(StandardMap, { onExcessProperty: "error" })
  const file = { $schema: "https://json-schema.org/draft/2020-12/schema", ...document.schema, $defs: document.definitions }
  return `${JSON.stringify(file, null, 2)}\n`
}
