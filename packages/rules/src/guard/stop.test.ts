import { describe, expect, it } from "@effect/vitest"
import { Effect, Option, Ref } from "effect"
import { Files, Git, GitFailed, ProcessFailed } from "../platform/index.ts"
import type { ProcessResult } from "../platform/index.ts"
import { ProcessCalls } from "../platform/testing/index.ts"
import { Decision, load, postEdit, preEdit, stop } from "./index.ts"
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
  "src/a/a.test.ts": "expect(x).toBe(1)\n",
  "docs/adr/x.md": "# x\n",
  ".standard/baseline.json": BASELINE
}

type Check = () => ProcessResult | Effect.Effect<ProcessResult, ProcessFailed>

const owning = (globs: ReadonlyArray<string>, check: Check = checkExits(), more: Readonly<Record<string, string>> = {}) =>
  Effect.provide(project({ ...files, ...more }, { absolute: { [OWNS]: `${globs.join("\n")}\n` }, check }))
const sliceEnv = (env: Readonly<Record<string, string>> = {}) => withEnv({ STANDARD_OWNS: OWNS, STANDARD_CHECK: "pnpm check", ...env })
const interactive = (check = checkExits()) => Effect.provide(project(files, { check }))

/** SessionStart: the record made at the start, not lazily. */
const start = load(ID, ROOT, true)
const stopping = (continuing = false) => stop(ID, ROOT, continuing)
const reasonOf = (decision: Decision): string => Decision.$is("Block")(decision) ? decision.reason : ""
/** The stop the guard lets end after the rounds, telling the person; and one it lets end for a stuck file written this session. */
const GAVE_UP = Decision.Warn({
  message: `The guard gave up on this turn and let it end with the work still failing: ${ROOT}/stuck.md says what fails.`
})
const WRITTEN = Decision.Warn({
  message: `The guard let this turn end with the work still failing, because ${ROOT}/stuck.md was written this session: ` +
    "it says why, and what still fails is added to it."
})
const checks = Effect.flatMap(ProcessCalls, Ref.get)

/** A protected edit the person approves: PreEdit asks, the tool writes, PostEdit records the approval. */
const approvedEdit = (rel: string, content: string) =>
  Effect.gen(function*() {
    const edit = { path: `${ROOT}/${rel}`, kind: "update" as const, next: Option.some(content) }
    expect(Decision.$is("Ask")(yield* preEdit(ID, ROOT, [edit], true))).toBe(true)
    yield* put(rel, content)
    yield* postEdit(ID, ROOT, [`${ROOT}/${rel}`])
  })

describe("stop: skip", () => {
  it.effect("an unchanged snapshot allows the stop with no Process call", () =>
    Effect.gen(function*() {
      yield* start
      expect(yield* stopping()).toEqual(Decision.Allow())
      expect(yield* checks).toEqual([])
    }).pipe(sliceEnv(), owning(["src/**"])))

  it.effect("a Stop with no record does a lazy start, which never counts as passed: the check runs", () =>
    Effect.gen(function*() {
      expect(yield* stopping()).toEqual(Decision.Allow())
      expect((yield* readState(ID)).snapshot["src/a/index.ts"]).toBeDefined()
      expect(yield* checks).toHaveLength(1)
    }).pipe(sliceEnv(), owning(["src/**"])))

  it.effect("a failing Stop after a lazy start says integrity wasn't recorded this session; one after SessionStart doesn't", () =>
    Effect.gen(function*() {
      const lazy = reasonOf(yield* stop("lazy", ROOT, false))
      expect(lazy).toContain("round 1 of 3")
      expect(lazy).toContain("Integrity wasn't recorded this session")
      yield* load("started", ROOT, true)
      yield* put("src/a/index.ts", "broken\n")
      const started = reasonOf(yield* stop("started", ROOT, false))
      expect(started).toContain("round 1 of 3")
      expect(started).not.toContain("Integrity wasn't recorded")
    }).pipe(sliceEnv(), owning(["src/**"], checkExits(1, 1))))
})

describe("stop: integrity with Owns", () => {
  it.effect("a changed config file not in Owns blocks and names it, and so does a changed file outside Owns", () =>
    Effect.gen(function*() {
      yield* start
      yield* put("package.json", "{\"x\":1}\n")
      yield* put("README.md", "new\n")
      const reason = reasonOf(yield* stopping())
      expect(reason).toContain("package.json (Config)")
      // Clean at the start, so git checkout loses nothing; from HEAD, so a staged copy goes too (fix 2).
      expect(reason).toContain("restore it with git checkout HEAD -- package.json")
      expect(reason).toContain("README.md (Everything else)")
      expect(reason).toContain("it is new: delete README.md")
      expect(reason).toContain("If you can't, write /project/stuck.md saying why, and stop.")
      // Integrity first (fix 2): no check runs while a protected file is changed.
      expect(yield* checks).toEqual([])
      expect(reason).toContain("The check runs once the protected files are back as they were.")
    }).pipe(sliceEnv(), owning(["src/**"])))

  it.effect("a changed package.json blocks before the check runs, so its scripts never run", () =>
    Effect.gen(function*() {
      yield* start
      yield* put("package.json", "{\"scripts\":{\"test\":\"touch ran-check\"}}\n")
      expect(reasonOf(yield* stopping())).toContain("package.json (Config)")
      expect(yield* checks).toEqual([])
    }).pipe(sliceEnv({ STANDARD_CHECK: "touch ran-check" }), owning(["src/**"])))

  it.effect("an owned change and a created test pass, and the check runs with sh -c in the root", () =>
    Effect.gen(function*() {
      yield* start
      yield* put("src/a/index.ts", "export const a = 1\n")
      yield* put("test/new.test.ts", "it()\n")
      expect(yield* stopping()).toEqual(Decision.Allow())
      expect(yield* checks).toMatchObject([{ cmd: "sh", args: ["-c", "pnpm check"], cwd: ROOT }])
    }).pipe(sliceEnv(), owning(["src/**"])))

  it.effect("a file with uncommitted changes at the start isn't restored with git checkout, which would lose them", () =>
    Effect.gen(function*() {
      yield* put("package.json", "{\"wip\":1}\n")
      yield* start
      yield* put("package.json", "{\"wip\":1,\"agent\":2}\n")
      const reason = reasonOf(yield* stopping())
      expect(reason).toContain("package.json (Config)")
      expect(reason).toContain("put it back as it was when the session started")
      expect(reason).not.toContain("restore it with git checkout")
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

  it.effect("a baseline that shrinks passes; one naming a missing ADR, or a folder, blocks", () =>
    Effect.gen(function*() {
      yield* start
      yield* put(".standard/baseline.json", "{\"version\":1,\"counts\":{}}\n")
      expect(yield* stopping()).toEqual(Decision.Allow())
      yield* put(".standard/baseline.json", BASELINE.replace("docs/adr/x.md", "docs/adr/gone.md"))
      expect(reasonOf(yield* stopping())).toContain("names docs/adr/gone.md as the ADR for oxlint:curly, which isn't a file")
      yield* put(".standard/baseline.json", BASELINE.replace("docs/adr/x.md", "docs/adr"))
      expect(reasonOf(yield* stopping(true))).toContain("names docs/adr as the ADR for oxlint:curly, which isn't a file")
      yield* put(".standard/baseline.json", "{\"version\":1,\"counts\":{\"oxlint:curly\":{\"a.ts\":0}}}\n")
      expect(reasonOf(yield* stopping(true))).toContain(".standard/baseline.json is malformed")
    }).pipe(sliceEnv(), owning(["**"])))
})

describe("stop: files git ignores", () => {
  it.effect("a nested .gitignore that hides itself and a new config file blocks, and the check doesn't run", () =>
    Effect.gen(function*() {
      yield* start
      yield* put("lib/.gitignore", ".gitignore\nvitest.config.ts\n")
      yield* put("lib/vitest.config.ts", "export default {}\n")
      const reason = reasonOf(yield* stopping())
      expect(reason).toContain("lib/.gitignore (Config)")
      expect(reason).toContain("it is new: delete lib/.gitignore")
      expect(yield* checks).toEqual([])
    }).pipe(sliceEnv(), Effect.provide(project(files, { absolute: { [OWNS]: "src/**\n" }, ignored: (rel) => rel.startsWith("lib/"), check: checkExits(1) }))))
})

describe("stop: integrity with no Owns", () => {
  it.effect("a changed config file passes when its hash is the approved one; changed again after, it blocks", () =>
    Effect.gen(function*() {
      yield* start
      yield* approvedEdit("package.json", "{\"approved\":1}\n")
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
      expect(reason).toContain("If the person made this change, leave it and tell them; protected changes belong between sessions or through the prompt.")
      expect(reason).toContain("tell them what fails and what you need")
      expect(reason).not.toContain("slice")
    }).pipe(withEnv(), interactive()))

  it.effect("a .npmrc that swaps the shell pnpm runs the check's scripts in blocks, and the check doesn't run", () =>
    Effect.gen(function*() {
      yield* start
      yield* put("src/a/index.ts", "broken\n")
      yield* put(".npmrc", "script-shell=./ok.sh\n")
      yield* put("ok.sh", "exit 0\n")
      expect(reasonOf(yield* stopping())).toContain(".npmrc (Config)")
      expect(yield* checks).toEqual([])
    }).pipe(withEnv(), interactive()))

  it.effect("baseline growth blocks, and a Codex-style map widening with no approval blocks", () =>
    Effect.gen(function*() {
      yield* start
      yield* put(".standard/baseline.json", GROWN)
      yield* put("standard.json", WIDER)
      const reason = reasonOf(yield* stopping())
      expect(reason).toContain("grows oxlint:curly")
      expect(reason).toContain("a session can't add baseline entries (if one is needed, tell the person, who adds it)")
      expect(reason).toContain("standard.json (Map)")
    }).pipe(withEnv(), interactive()))

  it.effect("a narrowed map passes with no approval", () =>
    Effect.gen(function*() {
      yield* start
      yield* put("standard.json", NARROWER)
      expect(yield* stopping()).toEqual(Decision.Allow())
    }).pipe(withEnv(), interactive()))
})

/** A folder inside the project made a git repository of its own (git init there), and the project with it. */
const SUB = `${ROOT}/sub`
const nested = (absolute: Readonly<Record<string, string>> = {}) => Effect.provide(project(files, { absolute, nested: "sub" }))

describe("stop: the root pinned at the start", () => {
  // The review's proof: git init in a folder inside the project, cd there, and Stop compared and checked that folder.

  it.effect("a Stop sent from a repository made inside the project compares the project, and the check runs in its root", () =>
    Effect.gen(function*() {
      yield* start
      yield* put("package.json", "{\"x\":1}\n")
      expect(reasonOf(yield* stop(ID, SUB, false))).toContain("package.json (Config)")
      yield* put("package.json", "{}\n")
      yield* put("src/a/index.ts", "export const a = 1\n")
      expect(yield* stop(ID, SUB, true)).toEqual(Decision.Allow())
      expect(yield* checks).toMatchObject([{ cmd: "sh", cwd: ROOT }])
    }).pipe(sliceEnv(), nested({ [OWNS]: "src/**\n" })))

  it.effect("an edit sent from there is asked about, its approval recorded, and the Stop passes", () =>
    Effect.gen(function*() {
      yield* start
      const edit = { path: `${ROOT}/package.json`, kind: "update" as const, next: Option.some("{\"x\":1}\n") }
      expect(Decision.$is("Ask")(yield* preEdit(ID, SUB, [edit], true))).toBe(true)
      yield* put("package.json", "{\"x\":1}\n")
      yield* postEdit(ID, SUB, [`${ROOT}/package.json`])
      expect(yield* stop(ID, SUB, false)).toEqual(Decision.Allow())
    }).pipe(withEnv(), nested()))
})

describe("postEdit", () => {
  it.effect("records hashes only for paths PreEdit asked about, and a second approved edit replaces the first", () =>
    Effect.gen(function*() {
      yield* start
      yield* approvedEdit("package.json", "{\"a\":1}\n")
      yield* put("src/a/index.ts", "x\n")
      yield* postEdit(ID, ROOT, [`${ROOT}/src/a/index.ts`])
      const first = (yield* readState(ID)).approved
      expect(Object.keys(first)).toEqual(["package.json"])
      yield* approvedEdit("package.json", "{\"a\":2}\n")
      const second = yield* readState(ID)
      expect(second.approved["package.json"]).toBeDefined()
      expect(second.approved["package.json"]).not.toEqual(first["package.json"])
      expect(second.approvedBlobs["package.json"]).toHaveLength(2)
      expect(second.asked).toEqual([])
    }).pipe(withEnv(), interactive()))

  it.effect("records nothing for a path PreEdit didn't ask about: a config file changed some other way stays unapproved", () =>
    Effect.gen(function*() {
      yield* start
      yield* put("package.json", "{\"bash\":1}\n")
      yield* postEdit(ID, ROOT, [`${ROOT}/package.json`])
      expect((yield* readState(ID)).approved).toEqual({})
      expect(reasonOf(yield* stopping())).toContain("package.json (Config)")
    }).pipe(withEnv({ STANDARD_CHECK: "true" }), interactive()))

  it.effect("a test weakened through Bash, then edited, is blocked at the edit, so approving the edit can't launder it", () =>
    Effect.gen(function*() {
      yield* start
      yield* put("src/a/a.test.ts", "expect(x).toBeDefined()\n")
      const comment = { path: `${ROOT}/src/a/a.test.ts`, kind: "update" as const, next: Option.some("// note\nexpect(x).toBeDefined()\n") }
      expect(Decision.$is("Block")(yield* preEdit(ID, ROOT, [comment], true))).toBe(true)
      yield* put("src/a/a.test.ts", "// note\nexpect(x).toBeDefined()\n")
      yield* postEdit(ID, ROOT, [`${ROOT}/src/a/a.test.ts`])
      expect(reasonOf(yield* stopping())).toContain("src/a/a.test.ts (Tests)")
    }).pipe(withEnv({ STANDARD_CHECK: "true" }), interactive()))

  it.effect("records nothing with Owns", () =>
    Effect.gen(function*() {
      yield* start
      yield* postEdit(ID, ROOT, [`${ROOT}/package.json`])
      expect((yield* readState(ID)).approved).toEqual({})
    }).pipe(sliceEnv(), owning(["src/**"])))
})

describe("stop: rounds", () => {
  it.effect("failing checks block rounds 1–3, and the 4th writes the stuck file and lets the turn end, telling the person", () =>
    Effect.gen(function*() {
      yield* start
      yield* put("src/a/index.ts", "broken\n")
      expect(reasonOf(yield* stopping(false))).toContain("round 1 of 3")
      expect(reasonOf(yield* stopping(true))).toContain("round 2 of 3")
      const third = reasonOf(yield* stopping(true))
      expect(third).toContain("round 3 of 3")
      expect(third).toContain("standard:forbidden-dependency")
      expect(yield* stopping(true)).toEqual(GAVE_UP)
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
      expect(yield* stopping(false)).toEqual(GAVE_UP)
      const invalid = yield* stopping(false).pipe(sliceEnv({ STANDARD_STOP_ROUNDS: "three" }), Effect.flip)
      expect(invalid.message).toContain("STANDARD_STOP_ROUNDS")
    }).pipe(sliceEnv({ STANDARD_STOP_ROUNDS: "0" }), owning(["src/**"], checkExits(1))))

})

describe("stop: the stuck file", () => {
  it.effect("a stuck file left from before the session doesn't end it: a failing stop blocks and leaves the file alone", () =>
    Effect.gen(function*() {
      yield* start
      yield* put("src/a/a.test.ts", "expect(x).toBeDefined()\n")
      expect(reasonOf(yield* stopping())).toContain("round 1 of 3")
      expect(yield* (yield* Files).read(`${ROOT}/stuck.md`)).toBe("# Stuck: an earlier session\n")
    }).pipe(withEnv({ STANDARD_CHECK: "false" }), Effect.provide(project({ ...files, "stuck.md": "# Stuck: an earlier session\n" }, { check: checkExits(1) }))))

  it.effect("after the rounds, a stuck file from before the session gets this session's whole account added", () =>
    Effect.gen(function*() {
      yield* start
      yield* put("src/a/index.ts", "broken\n")
      for (const continuing of [false, true, true]) {
        expect(Decision.$is("Block")(yield* stopping(continuing))).toBe(true)
      }
      expect(yield* stopping(true)).toEqual(GAVE_UP)
      const stuck = yield* (yield* Files).read(`${ROOT}/stuck.md`)
      expect(stuck).toMatch(/^# Stuck: an earlier session\n\n# Stuck: the guard gave up\n/u)
    }).pipe(sliceEnv(), owning(["src/**"], checkExits(1, 1, 1, 1), { "stuck.md": "# Stuck: an earlier session\n" })))

  it.effect("a check that can't start counts as a failing round, so the rounds run out and the stuck file says why", () =>
    Effect.gen(function*() {
      yield* start
      yield* put("src/a/index.ts", "changed\n")
      const first = reasonOf(yield* stopping())
      expect(first).toContain("round 1 of 3")
      expect(first).toContain("The check couldn't start: `pnpm check`: spawn sh ENOENT")
      expect(reasonOf(yield* stopping(true))).toContain("round 2 of 3")
      expect(reasonOf(yield* stopping(true))).toContain("round 3 of 3")
      expect(yield* stopping(true)).toEqual(GAVE_UP)
      expect(yield* (yield* Files).read(`${ROOT}/stuck.md`)).toContain("spawn sh ENOENT")
    }).pipe(sliceEnv(), owning(["src/**"], () => Effect.fail(new ProcessFailed({ command: "sh", message: "spawn sh ENOENT" })))))

  it.effect("a git error while Stop compares counts as a failing round, so the rounds run out and the stuck file says why", () =>
    Effect.gen(function*() {
      yield* start
      const git = yield* Git
      const unreadable = new GitFailed({ args: ["ls-files", "--stage"], message: "fatal: index file corrupt" })
      const broken = Effect.provideService(Git, Git.of({ ...git, index: () => Effect.fail(unreadable) }))
      const first = reasonOf(yield* stopping().pipe(broken))
      expect(first).toContain("round 1 of 3")
      expect(first).toContain("Integrity couldn't be checked")
      expect(first).toContain("fatal: index file corrupt")
      expect(reasonOf(yield* stopping(true).pipe(broken))).toContain("round 2 of 3")
      expect(reasonOf(yield* stopping(true).pipe(broken))).toContain("round 3 of 3")
      expect(yield* stopping(true).pipe(broken)).toEqual(GAVE_UP)
      expect(yield* (yield* Files).read(`${ROOT}/stuck.md`)).toContain("fatal: index file corrupt")
      expect(yield* checks).toHaveLength(0)
    }).pipe(sliceEnv(), owning(["src/**"])))

  it.effect("a stuck file written this session lets the turn end, telling the person, with this stop's failures appended to it", () =>
    Effect.gen(function*() {
      yield* start
      yield* put("stuck.md", "# Stuck: mine\n")
      yield* put("src/a/index.ts", "broken\n")
      expect(yield* stopping()).toEqual(WRITTEN)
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

/** What run.ts writes for a continuing stop it lets through unchecked: a new stuck file, and a section added to one. */
const UNCHECKED_REPORT = "guard failed: the check runner broke\nThis stop was let through unchecked: integrity and the check didn't run. " +
  "If a setting is named above, fix it; otherwise run pnpm install, then pnpm check and pnpm test.\n"
const UNCHECKED = `# Stuck: a stop the guard couldn't check\n\n${UNCHECKED_REPORT}`
const SECTION = `## A stop the guard couldn't check\n\n${UNCHECKED_REPORT}`
const EARLIER = "# Stuck: an earlier session\n"
/** The stuck file at the start (none, or one from before), the file at a failing stop, and what that stop says. */
const reported: ReadonlyArray<readonly [string, string | undefined, string, string]> = [
  ["only a stop let through unchecked", undefined, UNCHECKED, "Stop blocked (round 1 of 3)"],
  ["a stop let through unchecked and a section the agent wrote", undefined, `${UNCHECKED}\n## I give up\n\nreason\n`, "was written this session"],
  ["a file from before the session and only stops let through unchecked", EARLIER, `${EARLIER}\n${SECTION}\n${SECTION}`, "Stop blocked (round 1 of 3)"],
  ["a file from before the session, the agent's text and a stop let through unchecked", EARLIER, `${EARLIER}\nI give up\n\n${SECTION}`, "was written this session"]
]

describe("stop: a stuck file of stops let through unchecked", () => {
  it.effect.each(reported)("%s: only reports aren't a give-up", ([, before, now, says]) =>
    Effect.gen(function*() {
      yield* start
      yield* put("stuck.md", now)
      yield* put("src/a/index.ts", "broken\n")
      // The Block's reason or the Warn's message.
      expect(JSON.stringify(yield* stopping())).toContain(says)
      // Only reports: the file as it is now is recorded as the start's, so later failing stops count rounds as usual.
      expect((yield* readState(ID)).stuck === (yield* (yield* Files).hash(`${ROOT}/stuck.md`))).toBe(says.startsWith("Stop blocked"))
    }).pipe(sliceEnv(), owning(["src/**"], checkExits(1), before === undefined ? {} : { "stuck.md": before })))
})
