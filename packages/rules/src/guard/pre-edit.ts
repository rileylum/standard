import { join } from "node:path"
import { Effect, Option } from "effect"
import { MAP_FILE, narrows } from "../map/index.ts"
import { Decision } from "./model.ts"
import type { Edit } from "./model.ts"
import { canonical, under } from "./paths.ts"
import { classify, OWNS_MESSAGE, owned, STUCK_HINT } from "./policy.ts"
import type { PolicyClass } from "./policy.ts"
import { load, textOf } from "./session.ts"
import { stuckPath } from "./settings.ts"

/** One edit as the policy sees it: where it lands, relative to the root when inside it. */
interface Placed {
  readonly rel: Option.Option<string>
  /** The session's Owns file, wherever it is. */
  readonly ownsFile: boolean
  /** The stuck file, which an agent is always told it may write. */
  readonly stuck: boolean
  readonly kind: Edit["kind"]
  readonly next: Option.Option<string>
}

/** What PreEdit knows beyond the edit: the Owns globs (none for a person), the start snapshot and the map now. */
interface EditContext {
  readonly owns: Option.Option<ReadonlyArray<string>>
  readonly start: Readonly<Record<string, string>>
  readonly map: string | undefined
}

/**
 * A Block names the path, its class and why. With Owns it ends with the stuck hint; with none, a person is at the
 * keyboard and has no slice, and only the classes no one edits block, whose message already names the way.
 */
const blocked = (rel: string, entry: Pick<PolicyClass, "name" | "message">, context: EditContext): Decision =>
  Decision.Block({
    reason: `Blocked: ${rel} (${entry.name}): ${entry.message}.${Option.isSome(context.owns) ? ` ${STUCK_HINT}` : ""}`
  })

/** An Ask names the path, its class and why; each harness adds what the person can do (claude.ts, codex.ts). */
const asked = (rel: string, entry: PolicyClass): Decision =>
  Decision.Ask({ reason: `${rel} (${entry.name}): ${entry.message}.` })

/** Allowed if owned; otherwise blocked under Owns, or asked of the person when there is none. */
const whenOwned = (rel: string, entry: PolicyClass, context: EditContext): Decision =>
  Option.match(context.owns, {
    onNone: () => asked(rel, entry),
    onSome: (globs) => (owned(globs, rel) ? Decision.Allow() : blocked(rel, entry, context))
  })

/** A map edit: narrowing is free; with the next text unknown (a Codex Update or Move), Stop decides. */
const mapEdit = (rel: string, edit: Placed, entry: PolicyClass, context: EditContext): Decision => {
  if (Option.exists(context.owns, (globs) => owned(globs, rel))) {
    return Decision.Allow()
  }
  if (edit.kind === "update" && Option.isNone(edit.next)) {
    return Decision.Allow()
  }
  return narrows(context.map, Option.getOrUndefined(edit.next)) ? Decision.Allow() : whenOwned(rel, entry, context)
}

/** The policy (design 5.2) applied to one edit. */
const decide = (edit: Placed, context: EditContext): Decision => {
  if (edit.ownsFile) {
    return Decision.Block({ reason: `Blocked: this is the session's Owns file: ${OWNS_MESSAGE}. ${STUCK_HINT}` })
  }
  if (edit.stuck || Option.isNone(edit.rel)) {
    return Decision.Allow()
  }
  const rel = edit.rel.value
  const entry = classify(rel)
  switch (entry.rule) {
    case "never":
      return blocked(rel, entry, context)
    case "map":
      return mapEdit(rel, edit, entry, context)
    case "create-free":
      return edit.kind === "create" || context.start[rel] === undefined ? Decision.Allow() : whenOwned(rel, entry, context)
    case "owned":
      return whenOwned(rel, entry, context)
    case "free":
      return Option.isNone(context.owns) ? Decision.Allow() : whenOwned(rel, entry, context)
  }
}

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

/** PreEdit: the session's record (a lazy start if none), then each edit placed and decided. */
export const preEdit = Effect.fnUntraced(function*(session: string, cwd: string, edits: ReadonlyArray<Edit>) {
  const { root, state } = yield* load(session, cwd)
  const ownsFile = state.owns === null ? undefined : yield* canonical(state.owns.file)
  const stuck = yield* canonical(yield* stuckPath(root))
  const context: EditContext = {
    owns: Option.fromNullishOr(state.owns?.globs),
    start: state.snapshot,
    map: (yield* textOf(join(root, MAP_FILE))) ?? undefined
  }
  const decisions = yield* Effect.forEach(edits, (edit) =>
    canonical(edit.path).pipe(Effect.map((path): Decision =>
      decide({ rel: under(root, path), ownsFile: path === ownsFile, stuck: path === stuck, kind: edit.kind, next: edit.next }, context)
    )))
  return combine(decisions)
})
