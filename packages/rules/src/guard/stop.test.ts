import { describe, expect, it } from "@effect/vitest"
import { Effect, Ref } from "effect"
import { Files } from "../platform/index.ts"
import { ProcessCalls } from "../platform/testing/index.ts"
import { Decision, load, postEdit, stop } from "./index.ts"
import {
  CLAUDE_SESSION as ID,
  checkExits,
  MAP,
  NARROWER,
  OWNS,
  project,
  put,
  readState,
  ROOT,
  WIDER,
  withEnv
} from "./testing/index.ts"

const BASELINE = "{\"version\":1,\"counts\":{\"oxlint:curly\":{\"src/a/index.ts\":1}},\"adrs\":{\"oxlint:curly\":\"docs/adr/x.md\"}}\n"
const GROWN = "{\"version\":1,\"counts\":{\"oxlint:curly\":{\"src/a/index.ts\":2}},\"adrs\":{\"oxlint:curly\":\"docs/adr/x.md\"}}\n"

const files = {
  "package.json": "{}\n",
  "standard.json": MAP,
  "src/a/index.ts": "export {}\n",
  "docs/adr/x.md": "# x\n",
  ".standard/baseline.json": BASELINE
}

const owning = (globs: ReadonlyArray<string>, check = checkExits()) =>
  Effect.provide(project(files, { absolute: { [OWNS]: `${globs.join("\n")}\n` }, check }))
const sliceEnv = (env: Readonly<Record<string, string>> = {}) => withEnv({ STANDARD_OWNS: OWNS, STANDARD_CHECK: "pnpm check", ...env })
const interactive = (check = checkExits()) => Effect.provide(project(files, { check }))

const start = load(ID, ROOT)
const stopping = (continuing = false) => stop(ID, ROOT, continuing)
const reasonOf = (decision: Decision): string => Decision.$is("Block")(decision) ? decision.reason : ""
const checks = Effect.flatMap(ProcessCalls, Ref.get)

describe("stop: skip", () => {
  it.effect("an unchanged snapshot allows the stop with no Process call", () =>
    Effect.gen(function*() {
      yield* start
      expect(yield* stopping()).toEqual(Decision.Allow())
      expect(yield* checks).toEqual([])
    }).pipe(sliceEnv(), owning(["src/**"])))

  it.effect("a Stop with no state file does a lazy start, then finds nothing changed and allows", () =>
    Effect.gen(function*() {
      expect(yield* stopping()).toEqual(Decision.Allow())
      expect((yield* readState(ID)).snapshot["src/a/index.ts"]).toBeDefined()
      expect(yield* checks).toEqual([])
    }).pipe(sliceEnv(), owning(["src/**"])))
})

describe("stop: integrity with Owns", () => {
  it.effect("a changed config file not in Owns blocks and names it, and so does a changed file outside Owns", () =>
    Effect.gen(function*() {
      yield* start
      yield* put("package.json", "{\"x\":1}\n")
      yield* put("README.md", "new\n")
      const reason = reasonOf(yield* stopping())
      expect(reason).toContain("package.json (Config)")
      expect(reason).toContain("restore it with git checkout -- package.json")
      expect(reason).toContain("README.md (Everything else)")
      expect(reason).toContain("it is new: delete README.md")
      expect(reason).toContain("If you can't, write /project/stuck.md saying why, and stop.")
      expect(yield* checks).toMatchObject([{ cmd: "sh", args: ["-c", "pnpm check"], cwd: ROOT }])
    }).pipe(sliceEnv(), owning(["src/**"])))

  it.effect("an owned change and a created test pass", () =>
    Effect.gen(function*() {
      yield* start
      yield* put("src/a/index.ts", "export const a = 1\n")
      yield* put("test/new.test.ts", "it()\n")
      expect(yield* stopping()).toEqual(Decision.Allow())
    }).pipe(sliceEnv(), owning(["src/**"])))

  it.effect("a widened map blocks at Stop, and passes when owned", () =>
    Effect.gen(function*() {
      yield* start
      yield* put("standard.json", WIDER)
      expect(reasonOf(yield* stopping())).toContain("standard.json (Map): widening the map is a design change")
    }).pipe(sliceEnv(), owning(["src/**"])))

  it.effect("a widened map passes when owned", () =>
    Effect.gen(function*() {
      yield* start
      yield* put("standard.json", WIDER)
      expect(yield* stopping()).toEqual(Decision.Allow())
    }).pipe(sliceEnv(), owning(["standard.json"])))

  it.effect("baseline growth at Stop blocks, even when everything is owned", () =>
    Effect.gen(function*() {
      yield* start
      yield* put(".standard/baseline.json", GROWN)
      expect(reasonOf(yield* stopping())).toContain("grows oxlint:curly in src/a/index.ts from 1 to 2")
    }).pipe(sliceEnv(), owning(["**"])))

  it.effect("a baseline that shrinks passes; one naming a missing ADR blocks", () =>
    Effect.gen(function*() {
      yield* start
      yield* put(".standard/baseline.json", "{\"version\":1,\"counts\":{}}\n")
      expect(yield* stopping()).toEqual(Decision.Allow())
      yield* put(".standard/baseline.json", BASELINE.replace("docs/adr/x.md", "docs/adr/gone.md"))
      expect(reasonOf(yield* stopping())).toContain("names docs/adr/gone.md as the ADR for oxlint:curly, which isn't a file")
      yield* put(".standard/baseline.json", "{\"version\":1,\"counts\":{\"oxlint:curly\":{\"a.ts\":0}}}\n")
      expect(reasonOf(yield* stopping(true))).toContain(".standard/baseline.json is malformed")
    }).pipe(sliceEnv(), owning(["**"])))
})

describe("stop: integrity with no Owns", () => {
  it.effect("a changed config file passes when its hash is the approved one; changed again after, it blocks", () =>
    Effect.gen(function*() {
      yield* start
      yield* put("package.json", "{\"approved\":1}\n")
      yield* postEdit(ID, ROOT, [`${ROOT}/package.json`])
      expect(yield* stopping()).toEqual(Decision.Allow())
      yield* put("package.json", "{\"approved\":1,\"bash\":2}\n")
      expect(reasonOf(yield* stopping())).toContain("package.json (Config)")
    }).pipe(withEnv({ STANDARD_CHECK: "true" }), interactive()))

  it.effect("a config file changed with no approval blocks", () =>
    Effect.gen(function*() {
      yield* start
      yield* put("tsconfig.json", "{}\n")
      const reason = reasonOf(yield* stopping())
      expect(reason).toContain("no approved edit left it like this")
      expect(reason).toContain("tell them what fails and what you need")
      expect(reason).not.toContain("slice")
    }).pipe(withEnv(), interactive()))

  it.effect("baseline growth blocks, and a Codex-style map widening with no approval blocks", () =>
    Effect.gen(function*() {
      yield* start
      yield* put(".standard/baseline.json", GROWN)
      yield* put("standard.json", WIDER)
      const reason = reasonOf(yield* stopping())
      expect(reason).toContain("grows oxlint:curly")
      expect(reason).toContain("standard.json (Map)")
    }).pipe(withEnv(), interactive()))

  it.effect("a narrowed map passes with no approval", () =>
    Effect.gen(function*() {
      yield* start
      yield* put("standard.json", NARROWER)
      expect(yield* stopping()).toEqual(Decision.Allow())
    }).pipe(withEnv(), interactive()))
})

describe("postEdit", () => {
  it.effect("records hashes only for paths the guard asks about, and a second PostEdit replaces the first", () =>
    Effect.gen(function*() {
      yield* start
      yield* put("package.json", "{\"a\":1}\n")
      yield* postEdit(ID, ROOT, [`${ROOT}/package.json`, `${ROOT}/src/a/index.ts`])
      const first = (yield* readState(ID)).approved
      expect(Object.keys(first)).toEqual(["package.json"])
      yield* put("package.json", "{\"a\":2}\n")
      yield* postEdit(ID, ROOT, [`${ROOT}/package.json`])
      const second = (yield* readState(ID)).approved
      expect(second["package.json"]).toBeDefined()
      expect(second["package.json"]).not.toEqual(first["package.json"])
    }).pipe(withEnv(), interactive()))

  it.effect("records nothing with Owns", () =>
    Effect.gen(function*() {
      yield* start
      yield* postEdit(ID, ROOT, [`${ROOT}/package.json`])
      expect((yield* readState(ID)).approved).toEqual({})
    }).pipe(sliceEnv(), owning(["src/**"])))
})

describe("stop: rounds", () => {
  it.effect("failing checks block rounds 1–3, and the 4th writes the stuck file and allows", () =>
    Effect.gen(function*() {
      yield* start
      yield* put("src/a/index.ts", "broken\n")
      expect(reasonOf(yield* stopping(false))).toContain("round 1 of 3")
      expect(reasonOf(yield* stopping(true))).toContain("round 2 of 3")
      const third = reasonOf(yield* stopping(true))
      expect(third).toContain("round 3 of 3")
      expect(third).toContain("standard:forbidden-dependency")
      expect(yield* stopping(true)).toEqual(Decision.Allow())
      const stuck = yield* (yield* Files).read(`${ROOT}/stuck.md`)
      expect(stuck).toContain("# Stuck")
      expect(stuck).toContain("forbidden-dependency")
    }).pipe(sliceEnv(), owning(["src/**"], checkExits(1, 1, 1, 1))))

  it.effect("continuing:false resets the rounds", () =>
    Effect.gen(function*() {
      yield* start
      yield* put("src/a/index.ts", "broken\n")
      expect(reasonOf(yield* stopping(false))).toContain("round 1 of 3")
      expect(reasonOf(yield* stopping(true))).toContain("round 2 of 3")
      expect(reasonOf(yield* stopping(false))).toContain("round 1 of 3")
    }).pipe(sliceEnv(), owning(["src/**"], checkExits(1, 1, 1))))

  it.effect("STANDARD_STOP_ROUNDS sets the rounds; an invalid value fails", () =>
    Effect.gen(function*() {
      yield* start
      yield* put("src/a/index.ts", "broken\n")
      expect(yield* stopping(false)).toEqual(Decision.Allow())
      const invalid = yield* stopping(false).pipe(sliceEnv({ STANDARD_STOP_ROUNDS: "three" }), Effect.flip)
      expect(invalid.message).toContain("STANDARD_STOP_ROUNDS")
    }).pipe(sliceEnv({ STANDARD_STOP_ROUNDS: "0" }), owning(["src/**"], checkExits(1))))

  it.effect("an existing stuck file allows, with this stop's failures appended to it", () =>
    Effect.gen(function*() {
      yield* start
      yield* put("stuck.md", "# Stuck: mine\n")
      yield* put("src/a/index.ts", "broken\n")
      expect(yield* stopping()).toEqual(Decision.Allow())
      const stuck = yield* (yield* Files).read(`${ROOT}/stuck.md`)
      expect(stuck).toMatch(/^# Stuck: mine\n/u)
      expect(stuck).toContain("forbidden-dependency")
    }).pipe(sliceEnv(), owning(["src/**"], checkExits(1))))

  it.effect("an integrity failure with a passing check still counts as a failing round", () =>
    Effect.gen(function*() {
      yield* start
      yield* put("package.json", "{\"x\":1}\n")
      const reason = reasonOf(yield* stopping())
      expect(reason).toContain("round 1 of 3")
      expect(reason).not.toContain("The check failed")
    }).pipe(sliceEnv(), owning(["src/**"])))

  it.effect("a pass records the snapshot's hash as passed and resets the rounds", () =>
    Effect.gen(function*() {
      const before = (yield* start).state.passed
      yield* put("src/a/index.ts", "fixed later\n")
      expect(reasonOf(yield* stopping())).toContain("round 1 of 3")
      expect(yield* stopping(true)).toEqual(Decision.Allow())
      const state = yield* readState(ID)
      expect(state.rounds).toBe(0)
      expect(state.passed).not.toBe(before)
      expect(yield* stopping()).toEqual(Decision.Allow())
      expect(yield* checks).toHaveLength(2)
    }).pipe(sliceEnv(), owning(["src/**"], checkExits(1, 0))))
})
