import { join } from "node:path"
import { Effect, Option } from "effect"
import { Files, Git } from "../platform/index.ts"
import { Decision } from "./model.ts"
import { ABSENT } from "./integrity.ts"
import { canonical, checkoutOf } from "./paths.ts"
import type { Checkout } from "./paths.ts"
import { load, loadWorktree, save, saveWorktree, worktreesOf } from "./session.ts"

/** What one approved edit left: the file's hash, and the git blob id of its content ("absent" for both if it's gone). */
const approval = Effect.fnUntraced(function*(base: string, rel: string) {
  const files = yield* Files
  const full = join(base, rel)
  if (!(yield* files.exists(full))) {
    return { rel, hash: ABSENT, blob: ABSENT }
  }
  const [blob = ABSENT] = yield* (yield* Git).hashObjects(base, [rel])
  return { rel, hash: yield* files.hash(full), blob }
})

/** A checkout's approval bookkeeping: what PreEdit asked about, and what the person approved. */
interface Approvals {
  readonly approved: Readonly<Record<string, string>>
  readonly approvedBlobs: Readonly<Record<string, ReadonlyArray<string>>>
  readonly asked: ReadonlyArray<string>
}

/**
 * The approvals of the edited paths (relative to base) the checkout's PreEdit asked about, added to its record: none
 * when it asked about none of them.
 */
const approve = Effect.fnUntraced(function*(base: string, rels: ReadonlyArray<string>, state: Approvals) {
  const approvedNow = [...new Set(rels)].filter((rel) => state.asked.includes(rel))
  if (approvedNow.length === 0) {
    return Option.none<Approvals>()
  }
  const recorded = yield* Effect.forEach(approvedNow, (rel) => approval(base, rel))
  const updated: Approvals = {
    approved: { ...state.approved, ...Object.fromEntries(recorded.map(({ hash, rel }) => [rel, hash])) },
    approvedBlobs: {
      ...state.approvedBlobs,
      ...Object.fromEntries(recorded.map(({ blob, rel }) => [rel, [...new Set([...(state.approvedBlobs[rel] ?? []), blob])]]))
    },
    asked: state.asked.filter((rel) => !approvedNow.includes(rel))
  }
  return Option.some(updated)
})

/**
 * PostEdit (Claude only): the edit ran, so the person approved it. Each edited path PreEdit asked about gets its hash
 * recorded, replacing any earlier record, and its git blob added to the approved ones, so Stop can tell this change
 * (and git's staged or committed copy of it) from one made any other way. An edit in a linked worktree is recorded in
 * that worktree's record, by the path relative to it. A path PreEdit didn't ask about records nothing: an edit it
 * allowed needs no approval, and with Owns it never asks.
 */
export const postEdit = Effect.fnUntraced(function*(id: string, cwd: string, paths: ReadonlyArray<string>) {
  const session = yield* load(id, cwd)
  const { root, state } = session
  const worktrees = yield* worktreesOf(root)
  const edited = yield* Effect.forEach(paths, (path) => canonical(path).pipe(Effect.map((full) => checkoutOf(root, worktrees, full))))
  const landed: ReadonlyArray<Checkout> = edited.flatMap(Option.toArray)
  const inRoot = landed.flatMap((at) => (Option.isNone(at.worktree) ? [at.rel] : []))
  const forRoot = yield* approve(root, inRoot, state)
  if (Option.isSome(forRoot)) {
    yield* save({ ...session, state: { ...state, ...forRoot.value } })
  }
  const byWorktree = new Map<string, Array<string>>()
  for (const at of landed) {
    if (Option.isSome(at.worktree)) {
      byWorktree.set(at.worktree.value, [...(byWorktree.get(at.worktree.value) ?? []), at.rel])
    }
  }
  for (const [worktree, rels] of byWorktree) {
    const record = yield* loadWorktree(session, worktree)
    const forWorktree = yield* approve(worktree, rels, record.state)
    if (Option.isSome(forWorktree)) {
      yield* saveWorktree({ ...record, state: { ...record.state, ...forWorktree.value } })
    }
  }
  return Decision.Allow()
})
