import { Effect, Option } from "effect"
import { narrows } from "../map/index.ts"
import { Decision } from "./model.ts"
import type { Edit } from "./model.ts"
import { ABSENT } from "./integrity.ts"
import { canonical, under } from "./paths.ts"
import { classify, GIT_FOLDER, GUARD_STATE, HARNESS_SETTINGS, matches, OWNS_MESSAGE, owned, stuckHint } from "./policy.ts"
import type { PolicyClass } from "./policy.ts"
import { hashOf, load, save } from "./session.ts"
import { harnessFolders, stateRoot, stuckPath } from "./settings.ts"

/** One edit as the policy sees it: where it lands (relative to the root when inside it) and the file's hash now. */
interface Placed {
  readonly path: string
  readonly rel: Option.Option<string>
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

/** What PreEdit knows beyond the edit: the Owns globs (none for a person) and the session's start. */
interface EditContext {
  readonly owns: Option.Option<ReadonlyArray<string>>
  readonly places: Places
  /** The start snapshot, and the hash each approved edit left. */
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

/** Allowed if owned; otherwise blocked under Owns, or asked of the person when there is none. */
const whenOwned = (rel: string, edit: Placed, entry: PolicyClass, context: EditContext): Decision => {
  if (Option.isSome(context.owns)) {
    return owned(context.owns.value, rel) ? Decision.Allow() : blocked(rel, entry, context)
  }
  if (unapproved(rel, edit, context)) {
    return Decision.Block({
      reason: `Blocked: ${rel} (${entry.name}): it has changed since the session started without the person's approval ` +
        "(by a shell command, say), and approving this edit would approve that change too. Put it back as it was, " +
        "then make the edit."
    })
  }
  return Decision.Ask({ reason: `${rel} (${entry.name}): ${entry.message}.` })
}

/** A map edit: narrowing the start map is free; with the next text unknown (a Codex Update or Move), Stop decides. */
const mapEdit = (rel: string, edit: Placed, entry: PolicyClass, context: EditContext): Decision => {
  if (Option.exists(context.owns, (globs) => owned(globs, rel)) || (edit.kind === "update" && Option.isNone(edit.next))) {
    return Decision.Allow()
  }
  return narrows(context.map, Option.getOrUndefined(edit.next)) ? Decision.Allow() : whenOwned(rel, edit, entry, context)
}

/** The policy (design 5.2) applied to one edit inside the root. */
const inside = (rel: string, edit: Placed, context: EditContext): Decision => {
  const entry = classify(rel)
  switch (entry.rule) {
    case "never":
      return blocked(rel, entry, context)
    case "map":
      return mapEdit(rel, edit, entry, context)
    case "create-free":
      // Created means absent at the start, however the edit names itself: a Codex Add over a file is an update.
      return context.start[rel] === undefined ? Decision.Allow() : whenOwned(rel, edit, entry, context)
    case "owned":
      return whenOwned(rel, edit, entry, context)
    case "free":
      return Option.isNone(context.owns) ? Decision.Allow() : whenOwned(rel, edit, entry, context)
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
    () => Option.match(edit.rel, { onNone: () => Decision.Allow(), onSome: (rel) => inside(rel, edit, context) })
  )

const reasonOf = (decision: Decision): Option.Option<string> =>
  Decision.$match(decision, {
    Allow: () => Option.none(),
    Block: ({ reason }) => Option.some(reason),
    Ask: ({ reason }) => Option.some(reason)
  })

/** Several edits in one call: any Block blocks, else any Ask asks; the reasons are listed together. */
export const combine = (decisions: ReadonlyArray<Decision>): Decision => {
  const of = (tag: "Block" | "Ask") => decisions.filter(Decision.$is(tag)).flatMap((d) => Option.toArray(reasonOf(d)))
  const blocks = of("Block")
  if (blocks.length > 0) {
    return Decision.Block({ reason: blocks.join("\n") })
  }
  const asks = of("Ask")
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

/**
 * PreEdit: the session's record (a lazy start if none), then each edit placed and decided. When it asks and the
 * harness can ask (canAsk), it records the paths asked about, so PostEdit records the approval of those alone.
 */
export const preEdit = Effect.fnUntraced(function*(id: string, cwd: string, edits: ReadonlyArray<Edit>, canAsk: boolean) {
  const session = yield* load(id, cwd)
  const { root, state } = session
  const context: EditContext = {
    owns: Option.fromNullishOr(state.owns?.globs),
    places: yield* placesOf(state.owns?.file, root, session.gitDirs),
    start: state.snapshot,
    approved: state.approved,
    map: state.map ?? undefined
  }
  const all = yield* Effect.forEach(edits, (edit) =>
    canonical(edit.path).pipe(
      Effect.flatMap((path) =>
        hashOf(path).pipe(Effect.map((hash): Placed => ({ ...edit, path, rel: under(root, path), current: hash ?? ABSENT })))
      )
    ))
  const judged = all.map((edit) => ({ edit, decision: decide(edit, context) }))
  const decision = combine(judged.map((one) => one.decision))
  if (Decision.$is("Ask")(decision) && canAsk) {
    const asked = judged.flatMap((one) => (Decision.$is("Ask")(one.decision) ? Option.toArray(one.edit.rel) : []))
    yield* save({ ...session, state: { ...state, asked: [...new Set([...state.asked, ...asked])] } })
  }
  return decision
})
