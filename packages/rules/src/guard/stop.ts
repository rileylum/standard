import { createHash } from "node:crypto"
import { join, resolve } from "node:path"
import { Effect, Option, Result } from "effect"
import { BASELINE_FILE, decode as decodeBaseline } from "../baseline/index.ts"
import { MAP_FILE } from "../map/index.ts"
import { Files, Git, Process } from "../platform/index.ts"
import { Decision } from "./model.ts"
import { baselineCopies, baselineFailures, changedPaths, copyFailures, guardedCopy, pathFailures } from "./integrity.ts"
import type { Copies, IntegrityInput } from "./integrity.ts"
import { canonical, under } from "./paths.ts"
import { fingerprint, hashOf, load, save, textOf, tree, worktreeRecords } from "./session.ts"
import type { Session, Tree } from "./session.ts"
import { checkCommand, maxRounds, stuckPath } from "./settings.ts"
import { describe, recordStuck } from "./stuck.ts"
import type { Failures } from "./stuck.ts"

/**
 * Stop (design 5.3): skip when nothing changed since the start or the last pass; otherwise the integrity diff, and
 * only when that holds the check, then pass, or block for up to STANDARD_STOP_ROUNDS failing stops, and on the one
 * after that write the stuck file and let the session end, telling the person. A git or file error while comparing
 * is a failing stop too, so it uses up rounds rather than blocking every stop.
 */

/** The ADRs the baseline names now, each checked: a file (not a folder) inside the root, as --adr requires. */
const adrsInside = Effect.fnUntraced(function*(root: string, baseline: string | null) {
  const files = yield* Files
  const adrs = baseline === null
    ? []
    : Object.values(Option.getOrUndefined(yield* decodeBaseline(BASELINE_FILE, baseline).pipe(Effect.option))?.adrs ?? {})
  const inside = yield* Effect.filter(adrs, (adr) =>
    canonical(resolve(root, adr)).pipe(
      Effect.flatMap((path) => Option.isSome(under(root, path)) ? files.isFile(path) : Effect.succeed(false))
    ))
  return new Set(inside)
})

/** The blob an index entry ("<mode> <blob> <stage>") stages; a conflicted path's stages stay as they are. */
const stagedBlob = (entry: string): string => (entry.includes(",") ? entry : entry.split(" ")[1] ?? entry)

/** git's copies of the protected paths whose staged or committed copy changed since the start (integrity.ts). */
const copiesOf = Effect.fnUntraced(function*(root: string, input: IntegrityInput) {
  const git = yield* Git
  const { now, start } = input
  const staged = changedPaths(start.index, now.index).filter((rel) => guardedCopy(rel, input))
  const moved = now.head === start.head
    ? []
    : yield* git.treeDiff(root, Option.fromNullishOr(start.head), Option.fromNullishOr(now.head))
  const committed = moved.filter((rel) => guardedCopy(rel, input))
  const paths = [...new Set([...staged, ...committed])]
  const files = yield* Files
  const present = yield* Effect.filter(paths, (rel) => files.isFile(join(root, rel)))
  const worktreeBlobs = yield* git.hashObjects(root, present)
  const index = Object.fromEntries(staged.flatMap((rel) => Option.toArray(Option.fromNullishOr(now.index[rel])).map((entry) => [rel, stagedBlob(entry)])))
  const head = now.head === null ? {} : yield* git.treeBlobs(root, now.head, committed)
  // The map's and the baseline's copies are judged by their text; a conflicted entry names no single blob.
  const blobs = [index[MAP_FILE], head[MAP_FILE], index[BASELINE_FILE], head[BASELINE_FILE]]
    .filter((id): id is string => id !== undefined && /^[0-9a-f]+$/u.test(id))
  const texts = yield* Effect.forEach([...new Set(blobs)], (id) => git.blob(root, id).pipe(Effect.map((text) => [id, text] as const)))
  const copies: Copies = {
    staged,
    committed,
    index,
    head,
    start: start.head === null ? {} : yield* git.treeBlobs(root, start.head, paths),
    worktree: Object.fromEntries(present.map((rel, at) => [rel, worktreeBlobs[at] ?? ""])),
    texts: Object.fromEntries(texts)
  }
  return copies
})

/**
 * The baseline rule, for the working tree's baseline when it changed and for each copy git's index or a new commit
 * holds that the rule has to judge (integrity.ts), Owns or not.
 */
const baselineChecks = Effect.fnUntraced(function*(root: string, input: IntegrityInput, copies: Copies) {
  const worktree = changedPaths(input.start.snapshot, input.now.files).includes(BASELINE_FILE)
    ? [{ where: "worktree" as const, text: yield* textOf(join(root, BASELINE_FILE)) }]
    : []
  const judged = yield* Effect.forEach([...worktree, ...baselineCopies(copies)], ({ text, where }) =>
    adrsInside(root, text).pipe(Effect.map((inside) => baselineFailures(input, text, (adr) => inside.has(adr), where))))
  return judged.flat()
})

type Approvals = Readonly<Record<string, ReadonlyArray<string>>>

/** Each path's approvals across the records, each record's own approvals as lists. */
const gathered = (records: ReadonlyArray<Approvals>): Approvals =>
  Object.fromEntries(
    [...new Set(records.flatMap((record) => Object.keys(record)))].map((rel) => [rel, [...new Set(records.flatMap((record) => record[rel] ?? []))]])
  )

/** A record's approved hashes (one per path) as lists. */
const listed = (approved: Readonly<Record<string, string>>): Approvals =>
  Object.fromEntries(Object.entries(approved).map(([rel, hash]) => [rel, [hash]]))

const integrity = Effect.fnUntraced(function*(session: Session, now: Tree) {
  const { root, state } = session
  const stuck = under(root, yield* canonical(yield* stuckPath(root)))
  // What a person approved in a worktree counts when the same content reaches the same path in the root (design 5.6).
  const worktrees = yield* worktreeRecords(session)
  const input: IntegrityInput = {
    owns: Option.fromNullishOr(state.owns?.globs),
    start: state,
    now,
    map: { start: state.map ?? undefined, now: (yield* textOf(join(root, MAP_FILE))) ?? undefined },
    exempt: new Set(Option.toArray(stuck)),
    approved: gathered([listed(state.approved), ...worktrees.map((record) => listed(record.approved))]),
    approvedBlobs: gathered([state.approvedBlobs, ...worktrees.map((record) => record.approvedBlobs)])
  }
  const copies = yield* copiesOf(root, input)
  return [...pathFailures(input), ...copyFailures(input, copies), ...(yield* baselineChecks(root, input, copies))]
})

/**
 * What Stop reads of the project: its tree now and that tree's fingerprint, and, unless the fingerprint is the one
 * that last passed, the integrity failures. A git or file error on the way fails it.
 */
const scan = Effect.fnUntraced(function*(session: Session) {
  const now = yield* tree(session.root)
  const current = fingerprint(now)
  const found = current === session.state.passed
    ? Option.none()
    : Option.some(yield* integrity(session, now))
  return { current, found }
})

/**
 * Runs the check in the root with sh -c: none when it passes, else its exit code and output. A check that can't
 * start fails the same way (code null), so it uses up rounds rather than blocking every stop.
 */
const runCheck = Effect.fnUntraced(function*(root: string) {
  const command = yield* checkCommand
  return yield* (yield* Process).run("sh", ["-c", command], root).pipe(
    Effect.map((result) =>
      result.code === 0 ? Option.none() : Option.some({ command, code: result.code, output: `${result.stdout}${result.stderr}` })
    ),
    Effect.catchTag("ProcessFailed", (error) => Effect.succeed(Option.some({ command, code: null, output: error.message })))
  )
})

/**
 * With no Owns a person is at the keyboard: the agent fixes what it can and asks them about the rest, rather than
 * giving up into the stuck file, which is only the way to end the turn now.
 */
const withPerson = (stuck: string): string =>
  "Fix it and stop again. If the fix needs the person (a protected file they would have to approve, or a call that " +
  `is theirs), tell them what fails and what you need. To end the turn before the guard lets it, write ${stuck} ` +
  "saying the same, and stop."

/**
 * The stuck file's text for a stop let through unchecked, as run.ts and the template's Stop commands write it. A new
 * file is the title and one report; one that exists gains the heading and a report, after a blank line. A report is
 * the reason ("guard failed: …", "guard unavailable (exit N)", "guard: not a git repository"), then the line below
 * and the person's hint.
 */
export const UNCHECKED_TITLE = "# Stuck: a stop the guard couldn't check"
export const UNCHECKED_HEADING = "## A stop the guard couldn't check"
export const UNCHECKED_LINE = "This stop was let through unchecked: integrity and the check didn't run."

const literal = (text: string): string => text.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`)
/** One report: a reason that starts "guard" (a git error may run over lines, none of them a heading), then the line. */
const REPORT = `guard[^\\n]*\\n(?:(?!#)[^\\n]*\\n)*?${literal(UNCHECKED_LINE)} [^\\n]*\\n`
const SECTION = `\\n${literal(UNCHECKED_HEADING)}\\n\\n${REPORT}`
/** A file of reports alone: the title and a report, then any number of sections. */
const REPORTS_ALONE = new RegExp(`^${literal(UNCHECKED_TITLE)}\\n\\n${REPORT}(?:${SECTION})*$`, "u")
/** The last section of a file that ends in one, and what comes before it, less the newline that ends it. */
const LAST_SECTION = new RegExp(`^([\\s\\S]*)\\n${SECTION}$`, "u")

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex")

/**
 * Whether the text is the file there at the start (its hash) with sections added. The guard trims the end of what was
 * there and the Stop commands add a newline only when it lacks one, so what was there is what precedes the sections,
 * with or without a final newline. A section before the last one ends with that newline.
 */
const sectionsAddedTo = (text: string, start: string): boolean => {
  const found = LAST_SECTION.exec(text)
  if (found === null) {
    return false
  }
  const before = found[1] ?? ""
  return [`${before}\n`, before].some((was) => sha256(was) === start) || sectionsAddedTo(`${before}\n`, start)
}

/**
 * Whether the stuck file holds only reports of stops let through unchecked: the guard's own file of them, or the one
 * there at the start with only such sections added. Neither is the agent giving up.
 */
const onlyUnchecked = Effect.fnUntraced(function*(path: string, start: string | null) {
  const text = yield* (yield* Files).read(path).pipe(Effect.option)
  return Option.match(text, {
    onNone: () => false,
    onSome: (now) => REPORTS_ALONE.test(now) || (start !== null && sectionsAddedTo(now, start))
  })
})

/**
 * A failing stop: if the session wrote the stuck file (it isn't the one there at the start), add this stop's failures
 * to it and let the turn end; else block while rounds remain, and after that write the stuck file and let it end.
 * A turn that ends while the work still fails always tells the person (Warn), so giving up is never silent. A stuck
 * file that changed only by reports of stops let through unchecked isn't the session giving up: the file as it is now
 * is recorded as the start's, and the stop goes on as if it hadn't changed.
 */
const failed = Effect.fnUntraced(function*(found: Session, failures: Failures, max: number) {
  const stuck = yield* stuckPath(found.root)
  const written = yield* hashOf(stuck)
  const changed = written !== null && written !== found.state.stuck
  const session: Session = changed && (yield* onlyUnchecked(stuck, found.state.stuck))
    ? { ...found, state: { ...found.state, stuck: written } }
    : found
  const ours = written !== null && written !== session.state.stuck
  if (ours) {
    // The agent wrote it: it gave up on purpose, so this stop goes through with its failures on record.
    yield* recordStuck(stuck, failures, session.state.rounds, true)
    yield* save(session)
    return Decision.Warn({
      message: `The guard let this turn end with the work still failing, because ${stuck} was written this session: ` +
        "it says why, and what still fails is added to it."
    })
  }
  if (session.state.rounds < max) {
    const round = session.state.rounds + 1
    yield* save({ ...session, state: { ...session.state, rounds: round } })
    return Decision.Block({
      reason: `Stop blocked (round ${round} of ${max}): the work doesn't pass yet.\n\n${describe(failures, true)}\n\n` +
        (session.state.owns === null ? withPerson(stuck) : `Fix it and stop again. If you can't, write ${stuck} saying why, and stop.`)
    })
  }
  yield* recordStuck(stuck, failures, session.state.rounds, false)
  // The file just written is the session's own: later failing stops add to it.
  yield* save(session)
  return Decision.Warn({ message: `The guard gave up on this turn and let it end with the work still failing: ${stuck} says what fails.` })
})

export const stop = Effect.fnUntraced(function*(id: string, cwd: string, continuing: boolean) {
  const max = yield* maxRounds
  const loaded = yield* load(id, cwd)
  // The count is of failing stops in a row: a stop that doesn't follow a blocked one starts over.
  const session: Session = continuing ? loaded : { ...loaded, state: { ...loaded.state, rounds: 0 } }
  const scanned = yield* scan(session).pipe(
    Effect.map((found) => Result.succeed(found)),
    Effect.catchTags({
      GitFailed: (error) => Effect.succeed(Result.fail(error.message)),
      FileError: (error) => Effect.succeed(Result.fail(`${error.path}: ${error.message}`))
    })
  )
  if (Result.isFailure(scanned)) {
    const unchecked: Failures = { integrity: [], unchecked: Option.some(scanned.failure), check: Option.none(), lazy: session.state.lazy }
    return yield* failed(session, unchecked, max)
  }
  const { current, found } = scanned.success
  if (Option.isNone(found)) {
    yield* save(session)
    return Decision.Allow()
  }
  const failures: Failures = {
    integrity: found.value,
    unchecked: Option.none(),
    // Integrity first: a check run with a changed package.json would run the agent's script before the Block.
    check: found.value.length > 0 ? Option.none() : yield* runCheck(session.root),
    lazy: session.state.lazy
  }
  if (failures.integrity.length === 0 && Option.isNone(failures.check)) {
    yield* save({ ...session, state: { ...session.state, passed: current, rounds: 0 } })
    return Decision.Allow()
  }
  return yield* failed(session, failures, max)
})
