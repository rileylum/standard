import { Effect, Option } from "effect"
import { narrows } from "../map/index.ts"
import { Decision } from "./model.ts"
import type { Edit } from "./model.ts"
import { ABSENT } from "./integrity.ts"
import { canonical, checkoutOf, under } from "./paths.ts"
import type { Checkout } from "./paths.ts"
import { classify, GIT_FOLDER, GUARD_STATE, HARNESS_SETTINGS, matches, OWNS_MESSAGE, owned, stuckHint } from "./policy.ts"
import type { PolicyClass } from "./policy.ts"
import { hashOf, load, loadWorktree, save, saveWorktree, worktreesOf } from "./session.ts"
import type { Worktree } from "./session.ts"
import { harnessFolders, stateRoot, stuckPath } from "./settings.ts"

/** One edit as the policy sees it: the checkout it lands in (none outside the root) and the file's hash now. */
interface Placed {
  readonly path: string
  readonly checkout: Option.Option<Checkout>
  readonly kind: Edit["kind"]
  readonly next: Option.Option<string>
  readonly current: string
}

/** The places outside the root PreEdit knows, all by their real paths. */
interface Places {
  /** The session's Owns file, when there is one. */
  readonly owns: string | undefined
  /** The stuck file, which an agent is always told it may write. */
  readonly stuck: string
  readonly gitDirs: ReadonlyArray<string>
  readonly state: string
  readonly claude: ReadonlyArray<string>
  readonly codex: ReadonlyArray<string>
}

/**
 * What PreEdit knows beyond the edit: the Owns globs (none for a person) and the start of the checkout the edit lands
 * in (the session's for the root, the worktree record's for a worktree).
 */
interface EditContext {
  readonly owns: Option.Option<ReadonlyArray<string>>
  readonly places: Places
  /** The start snapshot, and the hash each approved edit left, by the path relative to the checkout. */
  readonly start: Readonly<Record<string, string>>
  readonly approved: Readonly<Record<string, string>>
  /** The map as the session started with it: narrowing is judged against it, not against the map on disk now. */
  readonly map: string | undefined
}

/**
 * A Block names the path, its class and why. With Owns it ends with the stuck hint; with none, a person is at the
 * keyboard and has no slice, and only the classes no one edits block, whose message already names the way.
 */
const blocked = (label: string, entry: { readonly name: string; readonly message: string }, context: EditContext) =>
  Decision.Block({
    reason: `Blocked: ${label} (${entry.name}): ${entry.message}.` +
      (Option.isSome(context.owns) ? ` ${stuckHint(context.places.stuck)}` : "")
  })

/**
 * A person can approve only the edit they are shown. A file in an asked-about class that already differs from the
 * start (and from what the person last approved) was changed some other way: approving now would approve that too.
 */
const unapproved = (rel: string, edit: Placed, context: EditContext): boolean =>
  edit.current !== (context.start[rel] ?? ABSENT) && edit.current !== context.approved[rel]

/**
 * How to put a changed file back: as it was, in the root; in a worktree, as the project had it, since a worktree's
 * protected files start from the root's start (design R4, review 2).
 */
const putBack = (at: Checkout): string =>
  Option.isNone(at.worktree)
    ? "Put it back as it was, then make the edit."
    : "Put it back as the project had it when the session started (a worktree's protected files start from the " +
      "project's, not from the worktree's own files or commits), then make the edit."

/** Allowed if owned; otherwise blocked under Owns, or asked of the person when there is none. */
const whenOwned = (at: Checkout, edit: Placed, entry: PolicyClass, context: EditContext): Decision => {
  const { label, rel } = at
  if (Option.isSome(context.owns)) {
    return owned(context.owns.value, rel) ? Decision.Allow() : blocked(label, entry, context)
  }
  if (unapproved(rel, edit, context)) {
    return Decision.Block({
      reason: `Blocked: ${label} (${entry.name}): it has changed since the session started without the person's approval ` +
        `(by a shell command, say), and approving this edit would approve that change too. ${putBack(at)}`
    })
  }
  return Decision.Ask({ reason: `${label} (${entry.name}): ${entry.message}.` })
}

/** A map edit: narrowing the start map is free; with the next text unknown (a Codex Update or Move), Stop decides. */
const mapEdit = (at: Checkout, edit: Placed, entry: PolicyClass, context: EditContext): Decision => {
  if (Option.exists(context.owns, (globs) => owned(globs, at.rel)) || (edit.kind === "update" && Option.isNone(edit.next))) {
    return Decision.Allow()
  }
  return narrows(context.map, Option.getOrUndefined(edit.next)) ? Decision.Allow() : whenOwned(at, edit, entry, context)
}

/**
 * The policy (design 5.2) applied to one edit inside the root, by the path relative to its checkout: a worktree is
 * judged as a copy of the project, so its src/a.ts is src/a.ts to the policy and to Owns.
 */
const inside = (at: Checkout, edit: Placed, context: EditContext): Decision => {
  const entry = classify(at.rel)
  switch (entry.rule) {
    case "never":
      return blocked(at.label, entry, context)
    case "map":
      return mapEdit(at, edit, entry, context)
    case "create-free":
      // Created means absent at the start, however the edit names itself: a Codex Add over a file is an update.
      return context.start[at.rel] === undefined ? Decision.Allow() : whenOwned(at, edit, entry, context)
    case "owned":
      return whenOwned(at, edit, entry, context)
    case "free":
      return Option.isNone(context.owns) ? Decision.Allow() : whenOwned(at, edit, entry, context)
  }
}

const isHarnessSettings = (path: string, places: Places): boolean => {
  const within = (dirs: ReadonlyArray<string>, globs: ReadonlyArray<string>) =>
    dirs.some((dir) => Option.exists(under(dir, path), (rel) => globs.some((glob) => matches(rel, glob))))
  return within(places.claude, HARNESS_SETTINGS.claude) || within(places.codex, HARNESS_SETTINGS.codex)
}

/** The places outside the policy's table: the Owns file, the stuck file, git's folders, the guard's own record. */
const placed = (edit: Placed, context: EditContext): Option.Option<Decision> => {
  const { places } = context
  const within = (dir: string) => Option.isSome(under(dir, edit.path)) || edit.path === dir
  if (edit.path === places.owns) {
    return Option.some(Decision.Block({ reason: `Blocked: this is the session's Owns file: ${OWNS_MESSAGE}. ${stuckHint(places.stuck)}` }))
  }
  if (edit.path === places.stuck) {
    return Option.some(Decision.Allow())
  }
  if (places.gitDirs.some(within)) {
    return Option.some(blocked(edit.path, GIT_FOLDER, context))
  }
  if (within(places.state)) {
    return Option.some(blocked(edit.path, GUARD_STATE, context))
  }
  if (Option.isSome(context.owns) && isHarnessSettings(edit.path, places)) {
    return Option.some(blocked(edit.path, HARNESS_SETTINGS, context))
  }
  return Option.none()
}

const decide = (edit: Placed, context: EditContext): Decision =>
  Option.getOrElse(
    placed(edit, context),
    () => Option.match(edit.checkout, { onNone: () => Decision.Allow(), onSome: (at) => inside(at, edit, context) })
  )

/** Several edits in one call: any Block blocks, else any Ask asks; the reasons are listed together. */
export const combine = (decisions: ReadonlyArray<Decision>): Decision => {
  const blocks = decisions.flatMap((decision) => (Decision.$is("Block")(decision) ? [decision.reason] : []))
  if (blocks.length > 0) {
    return Decision.Block({ reason: blocks.join("\n") })
  }
  const asks = decisions.flatMap((decision) => (Decision.$is("Ask")(decision) ? [decision.reason] : []))
  return asks.length > 0 ? Decision.Ask({ reason: asks.join("\n") }) : Decision.Allow()
}

const placesOf = Effect.fnUntraced(function*(owns: string | undefined, root: string, gitDirs: ReadonlyArray<string>) {
  const harness = yield* harnessFolders
  const found: Places = {
    owns: owns === undefined ? undefined : yield* canonical(owns),
    stuck: yield* canonical(yield* stuckPath(root)),
    gitDirs,
    state: yield* canonical(yield* stateRoot),
    claude: yield* Effect.forEach(harness.claude, canonical),
    codex: yield* Effect.forEach(harness.codex, canonical)
  }
  return found
})

/** Which checkout an edit's record is: "" for the root, else the worktree's real path. */
const recordOf = (at: Checkout): string => Option.getOrElse(at.worktree, () => "")

/** The paths (relative to their checkout) an Ask arose for in the checkout whose record is key. */
const askedIn = (judged: ReadonlyArray<{ readonly edit: Placed; readonly decision: Decision }>, key: string) =>
  judged.flatMap(({ decision, edit }) =>
    Decision.$is("Ask")(decision) ? Option.toArray(Option.filter(edit.checkout, (at) => recordOf(at) === key)).map((at) => at.rel) : []
  )

/**
 * PreEdit: the session's record (a lazy start if none), then each edit placed in its checkout and decided, a worktree's
 * edits against its own start record (made at the first edit that lands in it). When it asks and the harness can ask
 * (canAsk), it records the paths asked about in the record of the checkout each is in, so PostEdit records the approval
 * of those alone.
 */
export const preEdit = Effect.fnUntraced(function*(id: string, cwd: string, edits: ReadonlyArray<Edit>, canAsk: boolean) {
  const session = yield* load(id, cwd)
  const { root, state } = session
  const worktrees = yield* worktreesOf(root)
  const all = yield* Effect.forEach(edits, (edit) =>
    canonical(edit.path).pipe(
      Effect.flatMap((path) =>
        hashOf(path).pipe(
          Effect.map((hash): Placed => ({ ...edit, path, checkout: checkoutOf(root, worktrees, path), current: hash ?? ABSENT }))
        )
      )
    ))
  const landed = [...new Set(all.flatMap((edit) => Option.toArray(Option.flatMap(edit.checkout, (at) => at.worktree))))]
  const records = new Map<string, Worktree>()
  for (const worktree of landed) {
    records.set(worktree, yield* loadWorktree(session, worktree))
  }
  const shared = { owns: Option.fromNullishOr(state.owns?.globs), places: yield* placesOf(state.owns?.file, root, session.gitDirs) }
  const rootContext: EditContext = { ...shared, start: state.snapshot, approved: state.approved, map: state.map ?? undefined }
  const contextOf = (edit: Placed): EditContext => {
    const record = Option.getOrUndefined(Option.flatMap(edit.checkout, (at) => at.worktree))
    const found = record === undefined ? undefined : records.get(record)?.state
    return found === undefined
      ? rootContext
      : { ...shared, start: found.snapshot, approved: found.approved, map: found.map ?? undefined }
  }
  const judged = all.map((edit) => ({ edit, decision: decide(edit, contextOf(edit)) }))
  const decision = combine(judged.map((one) => one.decision))
  if (Decision.$is("Ask")(decision) && canAsk) {
    const asked = askedIn(judged, "")
    if (asked.length > 0) {
      yield* save({ ...session, state: { ...state, asked: [...new Set([...state.asked, ...asked])] } })
    }
    for (const [worktree, record] of records) {
      const here = askedIn(judged, worktree)
      if (here.length > 0) {
        yield* saveWorktree({ ...record, state: { ...record.state, asked: [...new Set([...record.state.asked, ...here])] } })
      }
    }
  }
  return decision
})
