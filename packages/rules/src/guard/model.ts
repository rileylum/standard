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
  PreEdit: { readonly session: string; readonly cwd: string; readonly edits: ReadonlyArray<Edit> }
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

/** Codex sent an apply_patch whose text the guard can't parse: it blocks, since it can't tell what would change. */
export class PatchUnreadable extends Schema.TaggedError<PatchUnreadable>()("PatchUnreadable", {
  message: Schema.String
}) {}

const Hashes = Schema.Record(Schema.String, Schema.String)

/**
 * A session's record, in $TMPDIR/standard-guard/<sha1 of root>/<session>.json (design 5.3). snapshot maps every file
 * git sees (plus ignored files under .claude/ and .codex/) to its sha256; approved maps a path a person approved to its
 * hash after the edit ("absent" when the edit removed it); passed is the snapshot digest at the start or the last pass.
 */
export const SessionState = Schema.Struct({
  owns: Schema.NullOr(Schema.Struct({ file: Schema.String, globs: Schema.Array(Schema.String) })),
  snapshot: Hashes,
  map: Schema.NullOr(Schema.String),
  baseline: Schema.NullOr(Schema.String),
  approved: Hashes,
  passed: Schema.String,
  rounds: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
})
export type SessionState = typeof SessionState.Type
