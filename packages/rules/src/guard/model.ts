import { Data, Schema } from "effect"
import type { Option } from "effect"

/** The guard's model: the events the adapters produce, the decisions they render, and a session's record. */

/** One file an edit tool is about to change. path is absolute; next is the content after the edit, when knowable. */
export interface Edit {
  readonly path: string
  readonly kind: "create" | "update" | "delete"
  readonly next: Option.Option<string>
}

/** The core's contract: the only thing the two adapters share. */
export type GuardEvent = Data.TaggedEnum<{
  SessionStart: { readonly session: string; readonly cwd: string }
  /** canAsk: the harness can ask the person now (Claude Code, unless it bypasses permissions; never Codex). */
  PreEdit: { readonly session: string; readonly cwd: string; readonly edits: ReadonlyArray<Edit>; readonly canAsk: boolean }
  /** Claude only: the edit ran, so the person approved it. */
  PostEdit: { readonly session: string; readonly cwd: string; readonly paths: ReadonlyArray<string> }
  /** continuing is the harness's stop_hook_active: this stop follows one the guard blocked. */
  Stop: { readonly session: string; readonly cwd: string; readonly continuing: boolean }
}>
export const GuardEvent = Data.taggedEnum<GuardEvent>()

export type Decision = Data.TaggedEnum<{
  Allow: Record<never, never>
  Block: { readonly reason: string }
  Ask: { readonly reason: string }
  /** Let it through, and show the person the message: a stop the guard lets end while the work still fails. */
  Warn: { readonly message: string }
}>
export const Decision = Data.taggedEnum<Decision>()

/** What a run gives back to main.ts: the text for each stream, and the exit code. */
export interface Output {
  readonly stdout: string
  readonly stderr: string
  readonly code: number
}

/** The guard can't do its job (bad state, a bad setting, an unreadable payload): it blocks, saying why. */
export class GuardFailed extends Schema.TaggedError<GuardFailed>()("GuardFailed", {
  message: Schema.String
}) {}

/**
 * The harness sent an edit the guard can't read (a Codex patch it can't parse, a Claude edit tool's input it can't
 * decode): it blocks, since it can't tell what would change.
 */
export class EditUnreadable extends Schema.TaggedError<EditUnreadable>()("EditUnreadable", {
  message: Schema.String
}) {}

const Hashes = Schema.Record(Schema.String, Schema.String)

/**
 * A session's record, in the guard's private folder (design 5.3): $XDG_RUNTIME_DIR/standard-guard, else
 * <TMPDIR>/standard-guard-<uid>, then <session>.json. root is the git root the session started in, pinned for the
 * session's life: every event judges paths, compares and runs the check there, wherever its cwd has moved since; and
 * gitDirs are git's folders for it. The start is what each Stop compares with: snapshot maps every file git sees
 * (plus ignored files under .claude/ and .codex/, and ignored .gitignore and .ignore files) to its sha256, index is
 * git's index (path → "<mode> <blob> <stage>"), head the commit HEAD named (null before the first), and dirty lists
 * the paths a commit didn't hold as they were (changed, staged or untracked), which git checkout can't put back.
 * approved maps a path a person approved to its hash after the last approved edit ("absent" when the edit removed
 * it), and approvedBlobs keeps the git blob id of every approved edit's result, for the copies git's index and
 * commits hold; asked lists the paths PreEdit asked about, whose approval PostEdit records. stuck is the stuck file's
 * hash at the start (null when there was none), so only one written in the session counts. lazy says the first hook
 * to run made the record, not SessionStart. passed fingerprints the files, the index and HEAD at the start or the last
 * pass ("" after a lazy start, so the first Stop always runs the check).
 */
export const SessionState = Schema.Struct({
  root: Schema.String,
  gitDirs: Schema.Array(Schema.String),
  owns: Schema.NullOr(Schema.Struct({ file: Schema.String, globs: Schema.Array(Schema.String) })),
  snapshot: Hashes,
  index: Hashes,
  head: Schema.NullOr(Schema.String),
  dirty: Schema.Array(Schema.String),
  map: Schema.NullOr(Schema.String),
  baseline: Schema.NullOr(Schema.String),
  approved: Hashes,
  approvedBlobs: Schema.Record(Schema.String, Schema.Array(Schema.String)),
  asked: Schema.Array(Schema.String),
  stuck: Schema.NullOr(Schema.String),
  lazy: Schema.Boolean,
  passed: Schema.String,
  rounds: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
})
export type SessionState = typeof SessionState.Type

/**
 * A linked worktree's start record (design 5.5), beside the session record: <session>.wt-<sha256(worktree)[:16]>.json,
 * made the first time an edit lands in the worktree. worktree is its real path and gitDir git's folder for it (from
 * its .git file): a later edit that finds another git dir at the same path makes the record afresh. snapshot and map
 * are the start its edits are judged against: the root session's start for every protected file and for the map
 * (design R4, review 2), the worktree's own hashes for the free ones; index and head are the worktree's at its first
 * edit. approved, approvedBlobs and asked are the approvals made in it, keyed by the path relative to the worktree,
 * which Stop accepts for the same path in the root.
 */
export const WorktreeState = Schema.Struct({
  worktree: Schema.String,
  gitDir: Schema.String,
  snapshot: Hashes,
  index: Hashes,
  head: Schema.NullOr(Schema.String),
  map: Schema.NullOr(Schema.String),
  approved: Hashes,
  approvedBlobs: Schema.Record(Schema.String, Schema.Array(Schema.String)),
  asked: Schema.Array(Schema.String)
})
export type WorktreeState = typeof WorktreeState.Type
