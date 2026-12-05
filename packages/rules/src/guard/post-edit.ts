import { join } from "node:path"
import { Effect, Option } from "effect"
import { Files, Git } from "../platform/index.ts"
import { Decision } from "./model.ts"
import { ABSENT } from "./integrity.ts"
import { canonical, under } from "./paths.ts"
import { load, save } from "./session.ts"

/** What one approved edit left: the file's hash, and the git blob id of its content ("absent" for both if it's gone). */
const approval = Effect.fnUntraced(function*(root: string, rel: string) {
  const files = yield* Files
  const full = join(root, rel)
  if (!(yield* files.exists(full))) {
    return { rel, hash: ABSENT, blob: ABSENT }
  }
  const [blob = ABSENT] = yield* (yield* Git).hashObjects(root, [rel])
  return { rel, hash: yield* files.hash(full), blob }
})

/**
 * PostEdit (Claude only): the edit ran, so the person approved it. Each edited path PreEdit asked about gets its hash
 * recorded, replacing any earlier record, and its git blob added to the approved ones, so Stop can tell this change
 * (and git's staged or committed copy of it) from one made any other way. A path PreEdit didn't ask about records
 * nothing: an edit it allowed needs no approval, and with Owns it never asks.
 */
export const postEdit = Effect.fnUntraced(function*(id: string, cwd: string, paths: ReadonlyArray<string>) {
  const session = yield* load(id, cwd)
  const { root, state } = session
  const edited = yield* Effect.forEach(paths, (path) => canonical(path).pipe(Effect.map((full) => under(root, full))))
  const approvedNow = [...new Set(edited.flatMap(Option.toArray))].filter((rel) => state.asked.includes(rel))
  if (approvedNow.length === 0) {
    return Decision.Allow()
  }
  const recorded = yield* Effect.forEach(approvedNow, (rel) => approval(root, rel))
  const approved = { ...state.approved, ...Object.fromEntries(recorded.map(({ hash, rel }) => [rel, hash])) }
  const approvedBlobs = {
    ...state.approvedBlobs,
    ...Object.fromEntries(recorded.map(({ blob, rel }) => [rel, [...new Set([...(state.approvedBlobs[rel] ?? []), blob])]]))
  }
  const asked = state.asked.filter((rel) => !approvedNow.includes(rel))
  yield* save({ ...session, state: { ...state, approved, approvedBlobs, asked } })
  return Decision.Allow()
})
