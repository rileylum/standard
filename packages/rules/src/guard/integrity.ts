import { Effect, Option, Result } from "effect"
import { BASELINE_FILE, decode as decodeBaseline, empty } from "../baseline/index.ts"
import { narrows } from "../map/index.ts"
import { classify, owned } from "./policy.ts"
import type { PolicyClass } from "./policy.ts"

/**
 * Stop's integrity diff (design 5.3): every path added, removed or re-hashed since the session started, by any route
 * (Bash included), held against the policy. Pure: the shell in stop.ts gathers the inputs.
 */

type Hashes = Readonly<Record<string, string>>

/** The hash PostEdit records for an approved edit that removed the file. */
export const ABSENT = "absent"

interface IntegrityInput {
  readonly owns: Option.Option<ReadonlyArray<string>>
  readonly start: Hashes
  readonly now: Hashes
  readonly approved: Hashes
  readonly map: { readonly start: string | undefined; readonly now: string | undefined }
  /** Paths the policy doesn't cover: the stuck file. */
  readonly exempt: ReadonlySet<string>
}

/** Every path added, removed or re-hashed between the two snapshots, sorted. */
export const changedPaths = (start: Hashes, now: Hashes): ReadonlyArray<string> =>
  [...new Set([...Object.keys(start), ...Object.keys(now)])].filter((rel) => start[rel] !== now[rel]).sort()

const restore = (rel: string, input: IntegrityInput): string =>
  input.start[rel] === undefined ? `it is new: delete ${rel}` : `restore it with git checkout -- ${rel}`

/** With Owns: owned paths, created tests and ADRs, a narrowed map. */
const allowedWithOwns = (rel: string, entry: PolicyClass, globs: ReadonlyArray<string>, input: IntegrityInput) =>
  owned(globs, rel) ||
  (entry.rule === "create-free" && input.start[rel] === undefined) ||
  (entry.rule === "map" && narrows(input.map.start, input.map.now))

/** With no Owns: unprotected paths, created tests and ADRs, a narrowed map, and the state a person approved. */
const allowedWithoutOwns = (rel: string, entry: PolicyClass, input: IntegrityInput) => {
  const approved = input.approved[rel]
  return entry.rule === "free" ||
    (entry.rule === "create-free" && input.start[rel] === undefined) ||
    (entry.rule === "map" && narrows(input.map.start, input.map.now)) ||
    (approved !== undefined && approved === (input.now[rel] ?? ABSENT))
}

const pathFailure = (rel: string, input: IntegrityInput): ReadonlyArray<string> => {
  const entry = classify(rel)
  // Generated files are rewritten by tools; the baseline has its own rule below.
  if (entry.name === "Generated" || entry.name === "Baseline" || input.exempt.has(rel)) {
    return []
  }
  const allowed = Option.match(input.owns, {
    onNone: () => allowedWithoutOwns(rel, entry, input),
    onSome: (globs) => allowedWithOwns(rel, entry, globs, input)
  })
  const why = Option.isNone(input.owns) ? `${entry.message}, and no approved edit left it like this` : entry.message
  return allowed ? [] : [`${rel} (${entry.name}): ${why}; ${restore(rel, input)}`]
}

/** The integrity failures for every changed path but the baseline. */
export const pathFailures = (input: IntegrityInput): ReadonlyArray<string> =>
  changedPaths(input.start, input.now).flatMap((rel) => pathFailure(rel, input))

const readBaseline = (text: string | null) => (text === null ? Effect.succeed(empty) : decodeBaseline(BASELINE_FILE, text))

/**
 * The baseline rule, Owns or not: no (rule, file) count grows over the start, and every ADR it names is a file inside
 * the root (adrInside). A missing baseline is empty; a malformed one fails, naming it.
 */
export const baselineFailures = (
  start: string | null,
  now: string | null,
  adrInside: (adr: string) => boolean
): ReadonlyArray<string> => {
  const before = Effect.runSync(readBaseline(start).pipe(Effect.orElseSucceed(() => empty)))
  const after = Effect.runSync(readBaseline(now).pipe(Effect.result))
  if (Result.isFailure(after)) {
    return [`${BASELINE_FILE} is malformed (${after.failure.message}); restore it with git checkout -- ${BASELINE_FILE}`]
  }
  const grown = Object.entries(after.success.counts).flatMap(([rule, files]) =>
    Object.entries(files).flatMap(([file, count]) => {
      const was = before.counts[rule]?.[file] ?? 0
      return count > was
        ? [`${BASELINE_FILE} grows ${rule} in ${file} from ${was} to ${count}: a session never adds baseline entries`]
        : []
    })
  )
  const unresolved = Object.entries(after.success.adrs ?? {}).flatMap(([rule, adr]) =>
    adrInside(adr) ? [] : [`${BASELINE_FILE} names ${adr} as the ADR for ${rule}, which isn't a file inside the project`]
  )
  const fix = start === null ? `it is new: delete ${BASELINE_FILE}` : `restore it with git checkout -- ${BASELINE_FILE}`
  return [...grown, ...unresolved].map((line) => `${line}; ${fix}`)
}
