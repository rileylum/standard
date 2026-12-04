import { join, resolve } from "node:path"
import { Effect, Option } from "effect"
import { BASELINE_FILE, decode as decodeBaseline } from "../baseline/index.ts"
import { MAP_FILE } from "../map/index.ts"
import { Files, Process } from "../platform/index.ts"
import { Decision } from "./model.ts"
import type { SessionState } from "./model.ts"
import { baselineFailures, changedPaths, pathFailures } from "./integrity.ts"
import { canonical, under } from "./paths.ts"
import { digest, load, save, snapshot, textOf } from "./session.ts"
import type { Session } from "./session.ts"
import { checkCommand, maxRounds, stuckPath } from "./settings.ts"
import { describe, recordStuck } from "./stuck.ts"
import type { Failures } from "./stuck.ts"

/**
 * Stop (design 5.3): skip when nothing changed since the start or the last pass; otherwise the integrity diff and the
 * check, both every time, then pass, or block for up to STANDARD_STOP_ROUNDS failing stops, and on the one after that
 * write the stuck file and let the session end.
 */

/** The ADRs the baseline names now, each checked: a file inside the root. */
const adrsInside = Effect.fnUntraced(function*(root: string, baseline: string | null) {
  const files = yield* Files
  const adrs = baseline === null
    ? []
    : Object.values(Option.getOrUndefined(yield* decodeBaseline(BASELINE_FILE, baseline).pipe(Effect.option))?.adrs ?? {})
  const inside = yield* Effect.filter(adrs, (adr) =>
    canonical(resolve(root, adr)).pipe(
      Effect.flatMap((path) => Option.isSome(under(root, path)) ? files.exists(path) : Effect.succeed(false))
    ))
  return new Set(inside)
})

const integrity = Effect.fnUntraced(function*(root: string, state: SessionState, now: Readonly<Record<string, string>>) {
  const stuck = under(root, yield* canonical(yield* stuckPath(root)))
  const paths = pathFailures({
    owns: Option.fromNullishOr(state.owns?.globs),
    start: state.snapshot,
    now,
    approved: state.approved,
    map: { start: state.map ?? undefined, now: (yield* textOf(join(root, MAP_FILE))) ?? undefined },
    exempt: new Set(Option.toArray(stuck))
  })
  if (!changedPaths(state.snapshot, now).includes(BASELINE_FILE)) {
    return paths
  }
  const baseline = yield* textOf(join(root, BASELINE_FILE))
  const inside = yield* adrsInside(root, baseline)
  return [...paths, ...baselineFailures(state.baseline, baseline, (adr) => inside.has(adr))]
})

/** Runs the check in the root with sh -c: none when it passes, else its exit code and output. */
const runCheck = Effect.fnUntraced(function*(root: string) {
  const command = yield* checkCommand
  const result = yield* (yield* Process).run("sh", ["-c", command], root)
  return result.code === 0
    ? Option.none()
    : Option.some({ command, code: result.code, output: `${result.stdout}${result.stderr}` })
})

/**
 * With no Owns a person is at the keyboard: the agent fixes what it can and asks them about the rest, rather than
 * giving up into the stuck file, which is only the way to end the turn now.
 */
const withPerson = (stuck: string): string =>
  "Fix it and stop again. If the fix needs the person (a protected file they would have to approve, or a call that " +
  `is theirs), tell them what fails and what you need. To end the turn before the guard lets it, write ${stuck} ` +
  "saying the same, and stop."

/** A failing stop: append to a stuck file that exists, block while rounds remain, else write the stuck file. */
const failed = Effect.fnUntraced(function*(session: Session, failures: Failures, max: number) {
  const stuck = yield* stuckPath(session.root)
  const files = yield* Files
  if (yield* files.exists(stuck)) {
    // The agent wrote it: it gave up on purpose, so this stop goes through with its failures on record.
    yield* recordStuck(stuck, failures, session.state.rounds)
    yield* save(session)
    return Decision.Allow()
  }
  if (session.state.rounds < max) {
    const round = session.state.rounds + 1
    yield* save({ ...session, state: { ...session.state, rounds: round } })
    return Decision.Block({
      reason: `Stop blocked (round ${round} of ${max}): the work doesn't pass yet.\n\n${describe(failures)}\n\n` +
        (session.state.owns === null ? withPerson(stuck) : `Fix it and stop again. If you can't, write ${stuck} saying why, and stop.`)
    })
  }
  yield* recordStuck(stuck, failures, session.state.rounds)
  yield* save(session)
  return Decision.Allow()
})

export const stop = Effect.fnUntraced(function*(id: string, cwd: string, continuing: boolean) {
  const max = yield* maxRounds
  const loaded = yield* load(id, cwd)
  // The count is of failing stops in a row: a stop that doesn't follow a blocked one starts over.
  const session: Session = continuing ? loaded : { ...loaded, state: { ...loaded.state, rounds: 0 } }
  const now = yield* snapshot(session.root)
  const current = digest(now)
  if (current === session.state.passed) {
    yield* save(session)
    return Decision.Allow()
  }
  const failures: Failures = {
    integrity: yield* integrity(session.root, session.state, now),
    check: yield* runCheck(session.root)
  }
  if (failures.integrity.length === 0 && Option.isNone(failures.check)) {
    yield* save({ ...session, state: { ...session.state, passed: current, rounds: 0 } })
    return Decision.Allow()
  }
  return yield* failed(session, failures, max)
})
