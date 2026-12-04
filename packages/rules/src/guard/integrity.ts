import { Effect, Option, Result } from "effect"
import { BASELINE_FILE, decode as decodeBaseline, empty } from "../baseline/index.ts"
import { narrows } from "../map/index.ts"
import type { SessionState } from "./model.ts"
import { classify, owned } from "./policy.ts"
import type { PolicyClass } from "./policy.ts"

/**
 * Stop's integrity diff (design 5.3): every path added, removed or re-hashed since the session started, by any route
 * (Bash included), held against the policy, and so is every copy git's index or a new commit holds of a protected
 * path. Pure: the shell in stop.ts gathers the inputs.
 */

type Hashes = Readonly<Record<string, string>>

/** The hash (or git blob id) of a file that isn't there: removed by an approved edit, or missing from a copy. */
export const ABSENT = "absent"

/** The working tree, git's index and HEAD at Stop. */
interface Now {
  readonly files: Hashes
  readonly index: Hashes
  readonly head: string | null
}

export interface IntegrityInput {
  readonly owns: Option.Option<ReadonlyArray<string>>
  readonly start: SessionState
  readonly now: Now
  readonly map: { readonly start: string | undefined; readonly now: string | undefined }
  /** Paths the policy doesn't cover: the stuck file. */
  readonly exempt: ReadonlySet<string>
}

/** Every path added, removed or re-hashed between the two snapshots, sorted. */
export const changedPaths = (start: Hashes, now: Hashes): ReadonlyArray<string> =>
  [...new Set([...Object.keys(start), ...Object.keys(now)])].filter((rel) => start[rel] !== now[rel]).sort()

/** Absent from the start's files and index: what "created" means for tests and ADRs. */
const createdInSession = (rel: string, input: IntegrityInput): boolean =>
  input.start.snapshot[rel] === undefined && input.start.index[rel] === undefined

/**
 * How to undo a change, without losing work: git checkout only for a path a commit held as it was at the start; a
 * path with uncommitted changes then has to be put back by hand. committed: a new commit holds the change.
 */
const restore = (rel: string, input: IntegrityInput, committed = false): string => {
  const { start, now } = input
  const then = committed ? ", then commit" : ""
  if (createdInSession(rel, input)) {
    return now.index[rel] === undefined && !committed
      ? `it is new: delete ${rel}`
      : `it is new: remove it with git rm -f -- ${rel}${then}`
  }
  if (start.head === null || start.dirty.includes(rel)) {
    return "it had uncommitted changes when the session started, which git checkout would lose: put it back as it " +
      `was when the session started${then}`
  }
  return now.head === start.head
    ? `restore it with git checkout HEAD -- ${rel}${then}`
    : `restore it with git checkout ${start.head.slice(0, 12)} -- ${rel}${then}`
}

/**
 * Whether a change to the path needs no look at its content: Generated paths (tools rewrite them) and the exempt
 * stuck file; with Owns, owned paths; with none, unprotected ones; and either way tests and ADRs the session created.
 */
const freeByPath = (rel: string, entry: PolicyClass, input: IntegrityInput): boolean =>
  entry.name === "Generated" || input.exempt.has(rel) ||
  (entry.rule === "create-free" && createdInSession(rel, input)) ||
  Option.match(input.owns, { onNone: () => entry.rule === "free", onSome: (globs) => owned(globs, rel) })

/** With no Owns: the state a person approved. Either way: a map that narrows the start map. */
const allowedByContent = (rel: string, entry: PolicyClass, input: IntegrityInput): boolean => {
  const approved = input.start.approved[rel]
  return (entry.rule === "map" && narrows(input.map.start, input.map.now)) ||
    (Option.isNone(input.owns) && approved !== undefined && approved === (input.now.files[rel] ?? ABSENT))
}

const why = (entry: PolicyClass, input: IntegrityInput): string =>
  Option.isNone(input.owns) ? `${entry.message}, and no approved edit left it like this` : entry.message

const pathFailure = (rel: string, input: IntegrityInput): ReadonlyArray<string> => {
  const entry = classify(rel)
  // The baseline has its own rule below.
  if (entry.name === "Baseline" || freeByPath(rel, entry, input) || allowedByContent(rel, entry, input)) {
    return []
  }
  return [`${rel} (${entry.name}): ${why(entry, input)}; ${restore(rel, input)}`]
}

/** The integrity failures for every changed path in the working tree but the baseline. */
export const pathFailures = (input: IntegrityInput): ReadonlyArray<string> =>
  changedPaths(input.start.snapshot, input.now.files).flatMap((rel) => pathFailure(rel, input))

/** Whether git's copies of the path need a look: any path but the free ones. */
export const guardedCopy = (rel: string, input: IntegrityInput): boolean => !freeByPath(rel, classify(rel), input)

/**
 * git's copies of the protected paths that changed since the start: the blob staged in the index now, the blob in
 * HEAD now (for paths a commit since the start changed), the blob in the start commit, and the blob the working
 * tree's file would stage as; maps holds the text of every staged or committed standard.json, by blob id.
 */
export interface Copies {
  readonly staged: ReadonlyArray<string>
  readonly committed: ReadonlyArray<string>
  readonly index: Hashes
  readonly head: Hashes
  readonly start: Hashes
  readonly worktree: Hashes
  readonly maps: Hashes
}

/**
 * A copy passes when it is the working tree's (which is judged on its own above), the start commit's, one a person
 * approved (with no Owns), or a map narrowing the start map.
 */
const copyAllowed = (rel: string, blob: string, input: IntegrityInput, copies: Copies): boolean =>
  blob === (copies.worktree[rel] ?? ABSENT) ||
  blob === (copies.start[rel] ?? ABSENT) ||
  (Option.isNone(input.owns) && (input.start.approvedBlobs[rel] ?? []).includes(blob)) ||
  (classify(rel).rule === "map" && narrows(input.map.start, copies.maps[blob]))

/** One copy of a path: staged in the index, or in a commit made since the start; its blob is "absent" when it has none. */
interface Copy {
  readonly rel: string
  readonly blob: string
  readonly where: "staged" | "committed"
}

const copyFailure = ({ blob, rel, where }: Copy, input: IntegrityInput, copies: Copies) => {
  if (copyAllowed(rel, blob, input, copies)) {
    return []
  }
  const entry = classify(rel)
  const copy = where === "staged"
    ? "the copy staged in git's index isn't the working tree's"
    : "a commit made since the session started changed it"
  return [`${rel} (${entry.name}): ${copy}; ${why(entry, input)}; ${restore(rel, input, where === "committed")}`]
}

/** The integrity failures for git's staged and committed copies of protected paths. */
export const copyFailures = (input: IntegrityInput, copies: Copies): ReadonlyArray<string> => [
  ...copies.staged.flatMap((rel) => copyFailure({ rel, blob: copies.index[rel] ?? ABSENT, where: "staged" }, input, copies)),
  ...copies.committed.flatMap((rel) => copyFailure({ rel, blob: copies.head[rel] ?? ABSENT, where: "committed" }, input, copies))
]

const NO_GROWTH = "a session can't add baseline entries (if one is needed, tell the person, who adds it)"

const readBaseline = (text: string | null) => (text === null ? Effect.succeed(empty) : decodeBaseline(BASELINE_FILE, text))

/**
 * The baseline rule, Owns or not: no (rule, file) count grows over the start, and every ADR it names is a file inside
 * the root (adrInside). A missing baseline is empty; a malformed one fails, naming it.
 */
export const baselineFailures = (
  input: IntegrityInput,
  now: string | null,
  adrInside: (adr: string) => boolean
): ReadonlyArray<string> => {
  const before = Effect.runSync(readBaseline(input.start.baseline).pipe(Effect.orElseSucceed(() => empty)))
  const after = Effect.runSync(readBaseline(now).pipe(Effect.result))
  const fix = restore(BASELINE_FILE, input)
  if (Result.isFailure(after)) {
    return [`${BASELINE_FILE} is malformed (${after.failure.message}); ${fix}`]
  }
  const grown = Object.entries(after.success.counts).flatMap(([rule, files]) =>
    Object.entries(files).flatMap(([file, count]) => {
      const was = before.counts[rule]?.[file] ?? 0
      return count > was ? [`${BASELINE_FILE} grows ${rule} in ${file} from ${was} to ${count}: ${NO_GROWTH}`] : []
    })
  )
  const unresolved = Object.entries(after.success.adrs ?? {}).flatMap(([rule, adr]) =>
    adrInside(adr) ? [] : [`${BASELINE_FILE} names ${adr} as the ADR for ${rule}, which isn't a file inside the project`]
  )
  return [...grown, ...unresolved].map((line) => `${line}; ${fix}`)
}
