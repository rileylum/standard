import { createHash, randomUUID } from "node:crypto"
import { dirname, join, resolve } from "node:path"
import { Effect, Option, Schema } from "effect"
import { BASELINE_FILE } from "../baseline/index.ts"
import { MAP_FILE } from "../map/index.ts"
import { Files, Git, seenFiles } from "../platform/index.ts"
import { GuardFailed, SessionState } from "./model.ts"
import { ownsFile, projectDir, stateRoot, stuckPath } from "./settings.ts"

/**
 * The session's record (design 5.3): written at SessionStart, or by whichever event first finds none (a lazy start),
 * so hooks added mid-session guard from that moment. It is keyed by the session id alone and pins the session's git
 * root: a later event's cwd (a cd into another repository, say) never moves it. A second start for the same session
 * keeps the record: the root, Owns and the snapshot are fixed for the session's life.
 */

/** A session as the events see it: its pinned git root, git's own folders for it, where its record lives, and the record. */
export interface Session {
  readonly root: string
  /** The working tree's git folder and the one its worktrees share (the same folder outside a linked worktree). */
  readonly gitDirs: ReadonlyArray<string>
  readonly file: string
  readonly state: SessionState
}

const SESSION_ID = /^[A-Za-z0-9_-]+$/u

/**
 * The ignore files Stop has to see even when git ignores them: one that ignores itself would otherwise hide what it
 * ignores, unseen.
 */
const IGNORE_FILES = [".gitignore", ".ignore"]

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex")

/** The git root that holds cwd and git's folders for it, all by their real paths. */
const locate = Effect.fnUntraced(function*(cwd: string) {
  const files = yield* Files
  const found = yield* (yield* Git).locate(cwd)
  const root = yield* files.realPath(found.toplevel)
  const gitDirs = yield* Effect.forEach([found.gitDir, found.commonDir], (dir) => files.realPath(dir))
  return { root, gitDirs: [...new Set(gitDirs)] }
})

/** The guard's private folder, made if missing; it fails unless only the current user can use it. */
const privateRoot = Effect.gen(function*() {
  const folder = yield* stateRoot
  yield* (yield* Files).privateFolder(folder)
  return folder
})

const stateFile = Effect.fnUntraced(function*(session: string) {
  if (!SESSION_ID.test(session)) {
    return yield* new GuardFailed({ message: `the session id ${JSON.stringify(session)} isn't [A-Za-z0-9_-]` })
  }
  return join(yield* privateRoot, `${session}.json`)
})

/**
 * Every file git sees, plus ignored files under .claude/ and .codex/, ignored .gitignore and .ignore files, and
 * always the map and baseline: path → hash.
 */
const snapshot = Effect.fnUntraced(function*(root: string) {
  const files = yield* Files
  const git = yield* Git
  const found = yield* Effect.all([
    seenFiles(root),
    git.ignoredUnder(root, ".claude"),
    git.ignoredUnder(root, ".codex"),
    git.ignoredNamed(root, IGNORE_FILES)
  ])
  const always = yield* Effect.filter([MAP_FILE, BASELINE_FILE], (rel) => files.exists(join(root, rel)))
  const paths = [...new Set([...found.flat(), ...always])].sort()
  const hashes = yield* Effect.forEach(paths, (rel) => files.hash(join(root, rel)))
  return Object.fromEntries(paths.map((rel, index) => [rel, hashes[index] ?? ""]))
})

/** The working tree, git's index and HEAD now: what Stop compares with the start. */
export interface Tree {
  readonly files: Readonly<Record<string, string>>
  readonly index: Readonly<Record<string, string>>
  readonly head: string | null
}

export const tree = Effect.fnUntraced(function*(root: string) {
  const git = yield* Git
  const found: Tree = {
    files: yield* snapshot(root),
    index: yield* git.index(root),
    head: Option.getOrNull(yield* git.head(root))
  }
  return found
})

const sorted = (hashes: Readonly<Record<string, string>>) => Object.entries(hashes).sort(([a], [b]) => a.localeCompare(b))

/** One hash for the files, the index and HEAD together: equal fingerprints mean nothing changed. */
export const fingerprint = (now: Tree): string => sha256(JSON.stringify([sorted(now.files), sorted(now.index), now.head]))

/** The file's text, or null when there is none. */
export const textOf = Effect.fnUntraced(function*(path: string) {
  const files = yield* Files
  return (yield* files.exists(path)) ? yield* files.read(path) : null
})

/** The file's sha256, or null when there is none. */
export const hashOf = Effect.fnUntraced(function*(path: string) {
  const files = yield* Files
  return (yield* files.exists(path)) ? yield* files.hash(path) : null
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

/** The paths git checkout can't put back as they are now: changed, staged, or not in the index at all. */
const dirtyPaths = Effect.fnUntraced(function*(root: string, now: Tree) {
  const git = yield* Git
  const untracked = Object.keys(now.files).filter((rel) => now.index[rel] === undefined)
  return [...new Set([...(yield* git.unstaged(root)), ...(yield* git.staged(root)), ...untracked])].sort()
})

const record = Effect.fnUntraced(function*(root: string, gitDirs: ReadonlyArray<string>, lazy: boolean) {
  const now = yield* tree(root)
  const state: SessionState = {
    root,
    gitDirs,
    owns: yield* readOwns(),
    snapshot: now.files,
    index: now.index,
    head: now.head,
    dirty: now.head === null ? [] : yield* dirtyPaths(root, now),
    map: yield* textOf(join(root, MAP_FILE)),
    baseline: yield* textOf(join(root, BASELINE_FILE)),
    approved: {},
    approvedBlobs: {},
    asked: [],
    stuck: yield* hashOf(yield* stuckPath(root)),
    lazy,
    passed: lazy ? "" : fingerprint(now),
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

/**
 * The session's record, made now if there is none: at SessionStart (starting), or else a lazy start. A record found
 * keeps its root, whatever cwd the event names. A new one pins the git root of the folder the session started in:
 * SessionStart's cwd, or for a lazy start the folder Claude Code names (CLAUDE_PROJECT_DIR), else the event's cwd.
 */
export const load = Effect.fnUntraced(function*(session: string, cwd: string, starting = false) {
  const file = yield* stateFile(session)
  const files = yield* Files
  if (yield* files.exists(file)) {
    const state = yield* decodeState(yield* files.read(file)).pipe(
      Effect.mapError((error) => new GuardFailed({ message: `the session record ${file} is malformed: ${error.message}` }))
    )
    const found: Session = { root: state.root, gitDirs: state.gitDirs, file, state }
    return found
  }
  const { root, gitDirs } = yield* locate(starting ? cwd : Option.getOrElse(yield* projectDir, () => cwd))
  const started: Session = { root, gitDirs, file, state: yield* record(root, gitDirs, !starting) }
  yield* save(started)
  return started
})
