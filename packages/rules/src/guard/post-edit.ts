import { Effect, Option } from "effect"
import { Files } from "../platform/index.ts"
import { Decision } from "./model.ts"
import { ABSENT } from "./integrity.ts"
import { canonical, under } from "./paths.ts"
import { asks, classify } from "./policy.ts"
import { load, save } from "./session.ts"

/**
 * PostEdit (Claude only): the edit ran, so the person approved it. With no Owns, each edited path the guard asks about
 * gets its hash recorded, replacing any earlier record, so Stop can tell this change from one made any other way.
 * With Owns nothing is asked, so nothing is recorded.
 */
export const postEdit = Effect.fnUntraced(function*(id: string, cwd: string, paths: ReadonlyArray<string>) {
  const session = yield* load(id, cwd)
  if (session.state.owns !== null) {
    return Decision.Allow()
  }
  const files = yield* Files
  const recorded = yield* Effect.forEach(paths, (path) =>
    canonical(path).pipe(
      Effect.flatMap((full) => {
        const rel = under(session.root, full)
        if (Option.isNone(rel) || !asks(classify(rel.value))) {
          return Effect.succeed<ReadonlyArray<readonly [string, string]>>([])
        }
        return files.exists(full).pipe(
          Effect.flatMap((present) => (present ? files.hash(full) : Effect.succeed(ABSENT))),
          Effect.map((hash) => [[rel.value, hash] as const])
        )
      })
    ))
  const approved = { ...session.state.approved, ...Object.fromEntries(recorded.flat()) }
  yield* save({ ...session, state: { ...session.state, approved } })
  return Decision.Allow()
})
