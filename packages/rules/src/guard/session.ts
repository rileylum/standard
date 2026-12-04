import { createHash, randomUUID } from "node:crypto"
import { dirname, join, resolve } from "node:path"
import { Effect, Option, Schema } from "effect"
import { BASELINE_FILE } from "../baseline/index.ts"
import { MAP_FILE } from "../map/index.ts"
import { Files, Git, seenFiles } from "../platform/index.ts"
import { GuardFailed, SessionState } from "./model.ts"
import { ownsFile, tempRoot } from "./settings.ts"

/**
 * The session's record (design 5.3): written at SessionStart, or by whichever event first finds none (a lazy start),
 * so hooks added mid-session guard from that moment. A second start for the same session keeps the record: Owns and
 * the snapshot are fixed for the session's life.
 */

/** A session as the events see it: the git root, where its record lives, and the record. */
export interface Session {
  readonly root: string
  readonly file: string
  readonly state: SessionState
}

const SESSION_ID = /^[A-Za-z0-9_-]+$/u

const sha = (algorithm: "sha1" | "sha256", text: string) => createHash(algorithm).update(text).digest("hex")

/** The git root that holds cwd, by its real path. */
const rootOf = Effect.fnUntraced(function*(cwd: string) {
  const files = yield* Files
  return yield* files.realPath(yield* (yield* Git).toplevel(cwd))
})

const stateFile = Effect.fnUntraced(function*(root: string, session: string) {
  if (!SESSION_ID.test(session)) {
    return yield* new GuardFailed({ message: `the session id ${JSON.stringify(session)} isn't [A-Za-z0-9_-]` })
  }
  return join(yield* tempRoot, "standard-guard", sha("sha1", root), `${session}.json`)
})

/** Every file git sees, plus ignored files under .claude/ and .codex/ and always the map and baseline: path → hash. */
export const snapshot = Effect.fnUntraced(function*(root: string) {
  const files = yield* Files
  const git = yield* Git
  const [seen, claude, codex] = yield* Effect.all([seenFiles(root), git.ignoredUnder(root, ".claude"), git.ignoredUnder(root, ".codex")])
  const always = yield* Effect.filter([MAP_FILE, BASELINE_FILE], (rel) => files.exists(join(root, rel)))
  const paths = [...new Set([...seen, ...claude, ...codex, ...always])].sort()
  const hashes = yield* Effect.forEach(paths, (rel) => files.hash(join(root, rel)))
  return Object.fromEntries(paths.map((rel, index) => [rel, hashes[index] ?? ""]))
})

/** One hash for a whole snapshot: equal digests mean nothing changed. */
export const digest = (hashes: Readonly<Record<string, string>>): string =>
  sha("sha256", JSON.stringify(Object.entries(hashes).sort(([a], [b]) => a.localeCompare(b))))

/** The file's text, or null when there is none. */
export const textOf = Effect.fnUntraced(function*(path: string) {
  const files = yield* Files
  return (yield* files.exists(path)) ? yield* files.read(path) : null
})

const readOwns = Effect.fnUntraced(function*() {
  const setting = yield* ownsFile
  if (Option.isNone(setting)) {
    return null
  }
  const file = resolve(setting.value)
  const files = yield* Files
  if (!(yield* files.exists(file))) {
    return yield* new GuardFailed({ message: `STANDARD_OWNS names ${file}, which doesn't exist` })
  }
  const globs = (yield* files.read(file)).split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
  return { file, globs }
})

const record = Effect.fnUntraced(function*(root: string) {
  const hashes = yield* snapshot(root)
  const state: SessionState = {
    owns: yield* readOwns(),
    snapshot: hashes,
    map: yield* textOf(join(root, MAP_FILE)),
    baseline: yield* textOf(join(root, BASELINE_FILE)),
    approved: {},
    passed: digest(hashes),
    rounds: 0
  }
  return state
})

const decodeState = Schema.decodeUnknownEffect(Schema.fromJsonString(SessionState))

/** Writes the record atomically: a temporary file beside it, then a rename over it. */
export const save = Effect.fnUntraced(function*(session: Session) {
  const files = yield* Files
  const temp = join(dirname(session.file), `.${randomUUID()}.tmp`)
  yield* files.write(temp, `${JSON.stringify(session.state)}\n`)
  yield* files.rename(temp, session.file)
})

/** The session's record, made now if there is none: the lazy start. */
export const load = Effect.fnUntraced(function*(session: string, cwd: string) {
  const root = yield* rootOf(cwd)
  const file = yield* stateFile(root, session)
  const files = yield* Files
  if (yield* files.exists(file)) {
    const state = yield* decodeState(yield* files.read(file)).pipe(
      Effect.mapError((error) => new GuardFailed({ message: `the session record ${file} is malformed: ${error.message}` }))
    )
    const found: Session = { root, file, state }
    return found
  }
  const started: Session = { root, file, state: yield* record(root) }
  yield* save(started)
  return started
})
