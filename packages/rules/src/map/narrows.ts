import { Option, Schema } from "effect"
import { mapProblems } from "./problems.ts"
import { StandardMap } from "./schema.ts"
import type { Module } from "./schema.ts"

// The same reading as decode in index.ts, synchronously: unknown keys fail, and so does any map problem.
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(StandardMap), { onExcessProperty: "error" })

const decodeMap = (text: string): Option.Option<StandardMap> =>
  decodeJson(text).pipe(Option.filter((map) => mapProblems(map).length === 0))

const subset = (items: ReadonlyArray<string> | undefined, of: ReadonlyArray<string> | undefined): boolean => {
  const allowed = new Set(of ?? [])
  return (items ?? []).every((item) => allowed.has(item))
}

const moduleNarrows = (was: Module, now: Module): boolean =>
  now.path === was.path &&
  subset(now.mayUse, was.mayUse) &&
  subset(now.entries, was.entries) &&
  subset(now.vendored, was.vendored)

/**
 * The P1 subset test (rules-package design, proposal 1): whether the map in next is the map in old or narrower. Every
 * list in a module only loosens the check as it grows (mayUse allows edges, entries exempts files from unused-code
 * checks, vendored exempts folders from standard:untyped-file), so removing items always narrows, and adding one, or a
 * module, or moving a module's path, widens. Both arguments are standard.json's text; no old map, or a next map that
 * doesn't decode (deleted, invalid JSON or schema), is not a narrowing.
 */
export const narrows = (old: string | undefined, next: string | undefined): boolean => {
  if (old === undefined || next === undefined) {
    return false
  }
  const before = decodeMap(old)
  const after = decodeMap(next)
  if (Option.isNone(before) || Option.isNone(after)) {
    return false
  }
  return Object.entries(after.value.modules).every(([name, module]) => {
    const was = before.value.modules[name]
    return was !== undefined && moduleNarrows(was, module)
  })
}
