import { Effect } from "effect"
import { usedEdges } from "../acl/fallow/index.ts"
import type { Edge } from "../acl/fallow/index.ts"
import type { EngineFailed, Finding } from "../findings/index.ts"
import { MAP_FILE } from "../map/index.ts"
import type { StandardMap } from "../map/index.ts"
import type { Files, Process } from "../platform/index.ts"
import { positionOf, stringPositions } from "./locate.ts"

const key = (from: string, to: string) => JSON.stringify([from, to])

/**
 * One standard:unused-dependency finding per allowed edge that no import uses, at that mayUse entry's line in
 * standard.json. `used` must be the whole project's import edges, even under --affected: an unchanged file can keep an
 * edge in use. `source` is the standard.json text the map was decoded from, so each finding points at its entry.
 */
export const unused = (map: StandardMap, used: ReadonlyArray<Edge>, source: string): ReadonlyArray<Finding> => {
  const inUse = new Set(used.map((edge) => key(edge.from, edge.to)))
  const positions = stringPositions(source)
  return Object.keys(map.modules).sort().flatMap((name) => {
    const mayUse = map.modules[name]?.mayUse ?? []
    return mayUse.flatMap((target, index): ReadonlyArray<Finding> => {
      if (inUse.has(key(name, target))) {
        return []
      }
      const finding: Finding = {
        engine: "standard",
        rule: "unused-dependency",
        file: MAP_FILE,
        severity: "error",
        message: `${name} may use ${target} but imports nothing from it.`,
        fix: `Remove ${target} from ${name}.mayUse in standard.json.`
      }
      const at = positionOf(positions, ["modules", name, "mayUse", index])
      return [at === undefined ? finding : { ...finding, line: at.line, col: at.col }]
    })
  })
}

/**
 * unused-dependency for a project: reads the whole project's edges through acl/fallow (never narrowed), worktrees'
 * folders (relative to root) left out, then compares them with the map.
 */
export const check = (
  map: StandardMap,
  source: string,
  root: string,
  worktrees: ReadonlyArray<string> = []
): Effect.Effect<ReadonlyArray<Finding>, EngineFailed, Process | Files> =>
  usedEdges(map, root, worktrees).pipe(Effect.map((used) => unused(map, used, source)))
