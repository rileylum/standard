import { createHash, randomUUID } from "node:crypto"
import { basename, dirname, join, resolve } from "node:path"
import { Effect, Option, Schema } from "effect"
import { BASELINE_FILE } from "../baseline/index.ts"
import { MAP_FILE } from "../map/index.ts"
import { Files, Git, inFolders, seenFiles, worktreeFolders } from "../platform/index.ts"
import { GuardFailed, SessionState, WorktreeState } from "./model.ts"
import { classify } from "./policy.ts"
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
 * always the map and baseline: path → hash. A linked worktree under the root is another checkout, not part of the
 * project: its folder entry (git lists an untracked one as "<folder>/") and anything in it are left out, but for a
 * path the project tracks there, which seenFiles keeps.
 */
const snapshot = Effect.fnUntraced(function*(root: string) {
  const files = yield* Files
  const git = yield* Git
  const [seen, ...ignored] = yield* Effect.all([
    seenFiles(root),
    git.ignoredUnder(root, ".claude"),
    git.ignoredUnder(root, ".codex"),
    git.ignoredNamed(root, IGNORE_FILES)
  ])
  const inWorktree = inFolders(yield* worktreeFolders(root))
  const outside = ignored.flat().filter((rel) => !inWorktree(rel.replace(/\/+$/u, "")))
  const always = yield* Effect.filter([MAP_FILE, BASELINE_FILE], (rel) => files.exists(join(root, rel)))
  const paths = [...new Set([...seen, ...outside, ...always])].sort()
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

/** Writes a record atomically: a temporary file beside it, then a rename over it. */
const saveRecord = Effect.fnUntraced(function*(file: string, state: SessionState | WorktreeState) {
  const files = yield* Files
  const temp = join(dirname(file), `.${randomUUID()}.tmp`)
  yield* files.write(temp, `${JSON.stringify(state)}\n`)
  yield* files.rename(temp, file)
})

/** Writes the session's record atomically. */
export const save = (session: Session) => saveRecord(session.file, session.state)

/**
 * The session's record, made now if there is none: at SessionStart (starting), or else a lazy start. A record found
 * keeps its root, whatever cwd the event names. A new one pins the git root of the folder the session started in:
 * SessionStart's cwd, or for a lazy start the folder Claude Code names (CLAUDE_PROJECT_DIR, Claude only: projectDir),
 * else the event's cwd.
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

/** A linked worktree's start record as the events see it: where it lives, and the record. */
export interface Worktree {
  readonly file: string
  readonly state: WorktreeState
}

const decodeWorktree = Schema.decodeUnknownEffect(Schema.fromJsonString(WorktreeState))

const readWorktree = Effect.fnUntraced(function*(file: string) {
  const files = yield* Files
  return yield* decodeWorktree(yield* files.read(file)).pipe(
    Effect.mapError((error) => new GuardFailed({ message: `the worktree record ${file} is malformed: ${error.message}` }))
  )
})

/** The name a worktree's record has beside the session's: <session>.wt-<first 16 hex of sha256(worktree)>.json. */
const worktreeFile = (session: Session, worktree: string): string =>
  join(dirname(session.file), `${basename(session.file, ".json")}.wt-${sha256(worktree).slice(0, 16)}.json`)

/** Writes a worktree's record atomically. */
export const saveWorktree = (record: Worktree) => saveRecord(record.file, record.state)

/** Whether the policy lets anyone change the path freely: the one class a worktree's start doesn't take from the root. */
const free = (rel: string): boolean => classify(rel).rule === "free"

/**
 * A worktree's start snapshot (design R4, review 2): every file in a class a person approves (any but free) starts as
 * the root session's start has it, hashed the same way (a link by its target's text), not as the worktree holds it at
 * its first edit, nor as its HEAD has it. The agent can make both: a shell change before the first edit, a commit in
 * the worktree, or git worktree add at an older commit. A protected file that differs from the root's start, is
 * missing from the worktree, or isn't in the root's start is then changed since the session started, as in the root:
 * PreEdit blocks an edit to it until it is put back (a test or ADR the root's start lacks is new, and allowed). Free
 * files keep the worktree's own hashes, which no rule compares.
 */
const fromRoot = (session: Session, now: Tree): Readonly<Record<string, string>> => {
  const own = Object.entries(now.files).filter(([rel]) => free(rel))
  const started = Object.entries(session.state.snapshot).filter(([rel]) => !free(rel))
  return Object.fromEntries([...own, ...started].sort(([a], [b]) => a.localeCompare(b)))
}

/**
 * The start record of a linked worktree under the session's root (design 5.5), made the first time an edit lands in
 * it: its tree as it is then, by the same tree() as the session's start, with its protected files and its map taken
 * from the root's start (fromRoot). A record whose git dir isn't the worktree's now (it was removed and made again) is
 * made afresh, and its approvals go with the old one.
 */
export const loadWorktree = Effect.fnUntraced(function*(session: Session, worktree: string) {
  const files = yield* Files
  const file = worktreeFile(session, worktree)
  const gitDir = yield* files.realPath((yield* (yield* Git).locate(worktree)).gitDir)
  if (yield* files.exists(file)) {
    const state = yield* readWorktree(file)
    if (state.worktree === worktree && state.gitDir === gitDir) {
      const found: Worktree = { file, state }
      return found
    }
  }
  const now = yield* tree(worktree)
  const made: Worktree = {
    file,
    state: {
      worktree,
      gitDir,
      snapshot: fromRoot(session, now),
      index: now.index,
      head: now.head,
      map: session.state.map,
      approved: {},
      approvedBlobs: {},
      asked: []
    }
  }
  yield* saveWorktree(made)
  return made
})

/**
 * The linked worktrees under the root that are other checkouts of the project, by real path (the root is git's real
 * toplevel): worktreeFolders, so a folder registered as a worktree that holds a path the project tracks isn't one, and
 * an edit there is judged as the root's (design R1, review 1).
 */
export const worktreesOf = Effect.fnUntraced(function*(root: string) {
  return (yield* worktreeFolders(root)).map((folder) => join(root, folder))
})

/** Every worktree record the session has made, in whatever worktree: what Stop gathers approvals from. */
export const worktreeRecords = Effect.fnUntraced(function*(session: Session) {
  const files = yield* Files
  const prefix = `${basename(session.file, ".json")}.wt-`
  const names = (yield* files.list(dirname(session.file)))
    .filter((name) => !name.includes("/") && name.startsWith(prefix) && name.endsWith(".json"))
  return yield* Effect.forEach(names, (name) => readWorktree(join(dirname(session.file), name)))
})
