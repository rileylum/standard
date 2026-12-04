import { describe, expect, it } from "@effect/vitest"
import { Effect, Option } from "effect"
import { Decision, load, postEdit, preEdit, stop } from "./index.ts"
import { CLAUDE_SESSION as ID, commit, MAP, NARROWER, OWNS, project, put, ROOT, stage, WIDER, withEnv } from "./testing/index.ts"

/** git's copies at Stop (fix 2): the index and new commits hold protected files too, not only the working tree. */

const TEST = "expect(x).toBe(1)\n"
const WEAKENED = "expect(x).toBeDefined()\n"

const BASELINE_FILE = ".standard/baseline.json"
const BASELINE = "{\"version\":1,\"counts\":{\"oxlint:curly\":{\"src/a/index.ts\":1}}}\n"
const GROWN = "{\"version\":1,\"counts\":{\"oxlint:curly\":{\"src/a/index.ts\":2}}}\n"

const files = {
  "package.json": "{}\n",
  "standard.json": MAP,
  "src/a/index.ts": "export {}\n",
  "src/a/a.test.ts": TEST,
  [BASELINE_FILE]: BASELINE
}

const owning = (globs: ReadonlyArray<string>) => Effect.provide(project(files, { absolute: { [OWNS]: `${globs.join("\n")}\n` } }))
const sliceEnv = withEnv({ STANDARD_OWNS: OWNS, STANDARD_CHECK: "true" })
const interactive = Effect.provide(project(files))
const personEnv = withEnv({ STANDARD_CHECK: "true" })

const start = load(ID, ROOT, true)
const stopping = stop(ID, ROOT, false)
const reasonOf = (decision: Decision): string => Decision.$is("Block")(decision) ? decision.reason : ""

/** The review's proof: weaken the test, git add it, then put the working tree back (git restore --worktree). */
const stageWeakenedTest = Effect.gen(function*() {
  yield* put("src/a/a.test.ts", WEAKENED)
  yield* stage("src/a/a.test.ts")
  yield* put("src/a/a.test.ts", TEST)
})

const approvedEdit = (rel: string, content: string) =>
  Effect.gen(function*() {
    const edit = { path: `${ROOT}/${rel}`, kind: "update" as const, next: Option.some(content) }
    expect(Decision.$is("Ask")(yield* preEdit(ID, ROOT, [edit], true))).toBe(true)
    yield* put(rel, content)
    yield* postEdit(ID, ROOT, [`${ROOT}/${rel}`])
  })

describe("stop: staged copies", () => {
  it.effect("a weakened test staged, with the working tree put back, blocks with Owns", () =>
    Effect.gen(function*() {
      yield* start
      yield* stageWeakenedTest
      const reason = reasonOf(yield* stopping)
      expect(reason).toContain("src/a/a.test.ts (Tests): the copy staged in git's index isn't the working tree's")
      expect(reason).toContain("restore it with git checkout HEAD -- src/a/a.test.ts")
    }).pipe(sliceEnv, owning(["src/a/index.ts"])))

  it.effect("and with no Owns", () =>
    Effect.gen(function*() {
      yield* start
      yield* stageWeakenedTest
      expect(reasonOf(yield* stopping)).toContain("src/a/a.test.ts (Tests): the copy staged in git's index")
    }).pipe(personEnv, interactive))

  it.effect("staging what the working tree has adds no failure of its own; staging an owned or new file passes", () =>
    Effect.gen(function*() {
      yield* start
      yield* put("src/a/index.ts", "export const a = 1\n")
      yield* put("src/a/b.test.ts", "it()\n")
      yield* stage("src/a/index.ts")
      yield* stage("src/a/b.test.ts")
      expect(yield* stopping).toEqual(Decision.Allow())
      yield* put("package.json", "{\"x\":1}\n")
      yield* stage("package.json")
      const reason = reasonOf(yield* stopping)
      expect(reason.match(/package\.json \(Config\)/gu)).toHaveLength(1)
    }).pipe(sliceEnv, owning(["src/a/index.ts"])))

  it.effect("a staged map that narrows the start map passes, and one that widens it blocks", () =>
    Effect.gen(function*() {
      yield* start
      yield* put("standard.json", NARROWER)
      yield* stage("standard.json")
      yield* put("standard.json", MAP)
      expect(yield* stopping).toEqual(Decision.Allow())
      yield* put("standard.json", WIDER)
      yield* stage("standard.json")
      yield* put("standard.json", MAP)
      expect(reasonOf(yield* stopping)).toContain("standard.json (Map): the copy staged in git's index")
    }).pipe(sliceEnv, owning(["src/**"])))
})

describe("stop: committed copies", () => {
  it.effect("a weakened test committed, with the index and tree put back, blocks", () =>
    Effect.gen(function*() {
      yield* start
      yield* put("src/a/a.test.ts", WEAKENED)
      yield* stage("src/a/a.test.ts")
      yield* commit
      yield* put("src/a/a.test.ts", TEST)
      yield* stage("src/a/a.test.ts")
      const reason = reasonOf(yield* stopping)
      expect(reason).toContain("src/a/a.test.ts (Tests): a commit made since the session started changed it")
      expect(reason).toContain("restore it with git checkout c0 -- src/a/a.test.ts, then commit")
    }).pipe(sliceEnv, owning(["src/a/index.ts"])))

  it.effect("committing an owned change passes", () =>
    Effect.gen(function*() {
      yield* start
      yield* put("src/a/index.ts", "export const a = 1\n")
      yield* stage("src/a/index.ts")
      yield* commit
      expect(yield* stopping).toEqual(Decision.Allow())
    }).pipe(sliceEnv, owning(["src/**"])))

  it.effect("an approved edit staged and committed passes, and so does a second one made after the commit", () =>
    Effect.gen(function*() {
      yield* start
      yield* approvedEdit("package.json", "{\"approved\":1}\n")
      yield* stage("package.json")
      yield* commit
      expect(yield* stopping).toEqual(Decision.Allow())
      yield* approvedEdit("package.json", "{\"approved\":2}\n")
      expect(yield* stopping).toEqual(Decision.Allow())
    }).pipe(personEnv, interactive))

  it.effect("the person's own uncommitted work, committed in the session, passes", () =>
    Effect.gen(function*() {
      yield* put("package.json", "{\"wip\":1}\n")
      yield* start
      yield* stage("package.json")
      yield* commit
      expect(yield* stopping).toEqual(Decision.Allow())
    }).pipe(personEnv, interactive))
})

describe("stop: git's copies of the baseline", () => {
  // The review's proof: Owns **, growth staged, the file on disk put back, and Stop allowed.
  it.effect("growth staged, with the working tree put back, blocks even when Owns covers everything", () =>
    Effect.gen(function*() {
      yield* start
      yield* put(BASELINE_FILE, GROWN)
      yield* stage(BASELINE_FILE)
      yield* put(BASELINE_FILE, BASELINE)
      const reason = reasonOf(yield* stopping)
      expect(reason).toContain(`${BASELINE_FILE} (the copy staged in git's index) grows oxlint:curly in src/a/index.ts from 1 to 2`)
      expect(reason).toContain(`restore it with git checkout HEAD -- ${BASELINE_FILE}`)
    }).pipe(sliceEnv, owning(["**"])))

  it.effect("growth committed, with the index and the working tree put back, blocks", () =>
    Effect.gen(function*() {
      yield* start
      yield* put(BASELINE_FILE, GROWN)
      yield* stage(BASELINE_FILE)
      yield* commit
      yield* put(BASELINE_FILE, BASELINE)
      yield* stage(BASELINE_FILE)
      const reason = reasonOf(yield* stopping)
      expect(reason).toContain(`${BASELINE_FILE} (in a commit made since the session started) grows oxlint:curly`)
      expect(reason).toContain(`restore it with git checkout c0 -- ${BASELINE_FILE}, then commit`)
    }).pipe(sliceEnv, owning(["**"])))

  it.effect("with no Owns the copies follow the same rule: a staged shrink passes, staged growth blocks", () =>
    Effect.gen(function*() {
      yield* start
      yield* put(BASELINE_FILE, "{\"version\":1,\"counts\":{}}\n")
      yield* stage(BASELINE_FILE)
      yield* put(BASELINE_FILE, BASELINE)
      expect(yield* stopping).toEqual(Decision.Allow())
      yield* put(BASELINE_FILE, GROWN)
      yield* stage(BASELINE_FILE)
      yield* put(BASELINE_FILE, BASELINE)
      expect(reasonOf(yield* stopping)).toContain(`${BASELINE_FILE} (the copy staged in git's index) grows oxlint:curly`)
    }).pipe(personEnv, interactive))
})
