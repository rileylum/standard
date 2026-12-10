import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { FileError, Files, GitFailed } from "../platform/index.ts"
import { filesLayer, gitLayer, processLayer } from "../platform/testing/index.ts"
import { run } from "./index.ts"
import {
  CLAUDE_SESSION,
  CODEX_SESSION,
  OWNS,
  patchCall,
  payload,
  project,
  readState,
  stateFile,
  toolCall,
  withEnv
} from "./testing/index.ts"

const files = { "package.json": "{}\n", "src/a/index.ts": "export {}\n", "src/a/a.test.ts": "it()\n" }
const env = withEnv({ STANDARD_OWNS: OWNS })
const inProject = (check = () => ({ stdout: "", stderr: "", code: 0 })) =>
  Effect.provide(project(files, { absolute: { [OWNS]: "src/**\n" }, check }))
const hasState = (session: string) => Effect.flatMap(Files, (f) => f.exists(stateFile(session)))
const outsideGitWith = (fs: Layer.Layer<Files>) =>
  Effect.provide(Layer.mergeAll(
    gitLayer({
      locate: () =>
        Effect.fail(new GitFailed({ args: ["rev-parse"], message: "fatal: not a git repository (or any of the parent directories): .git" }))
    }),
    fs,
    processLayer(() => ({ stdout: "", stderr: "", code: 0 }))
  ))
const outsideGit = outsideGitWith(filesLayer({}))
/** A Files whose every write fails, over the fake. */
const unwritable = Layer.effect(
  Files,
  Effect.map(Files, (files) =>
    Files.of({ ...files, write: (path) => Effect.fail(new FileError({ path, message: "read-only file system" })) }))
).pipe(Layer.provide(filesLayer({})))
const STUCK_TITLE = "# Stuck: a stop the guard couldn't check"
/** A check runner that throws for its first calls, then works and fails. */
const brokenThenFailing = (broken: number) => {
  const calls = { made: 0 }
  return () => {
    calls.made += 1
    if (calls.made <= broken) {
      throw new Error("the check runner broke")
    }
    return { stdout: "check output\n", stderr: "", code: 1 }
  }
}
const continuingStop = payload("claude-stop", { stop_hook_active: true })
const readFile = (path: string) => Effect.flatMap(Files, (f) => f.read(path))
const fileExists = (path: string) => Effect.flatMap(Files, (f) => f.exists(path))

describe("run: dispatch", () => {
  const usage: ReadonlyArray<readonly [ReadonlyArray<string>]> = [
    [["claude"]],
    [["vim", "stop"]],
    [["codex", "post-edit"]],
    [["claude", "stop", "extra"]],
    [[]]
  ]
  it.effect.each(usage)(
    "%j is a usage error: code 2",
    ([argv]) =>
      Effect.gen(function*() {
        const output = yield* run(argv, "{}")
        expect(output.code).toBe(2)
        expect(output.stderr).toContain("usage: node dist/guard/main.js <claude|codex>")
      }).pipe(env, inProject())
  )

  it.effect("a Claude Write outside Owns blocks with exit 2; one inside exits 0", () =>
    Effect.gen(function*() {
      const blocked = yield* run(["claude", "pre-edit"], toolCall("Write", { file_path: "/project/package.json", content: "{}" }))
      expect(blocked.code).toBe(2)
      expect(blocked.stderr).toContain("Blocked: package.json (Config)")
      const allowed = yield* run(["claude", "pre-edit"], toolCall("Write", { file_path: "/project/src/a/b.ts", content: "x" }))
      expect(allowed).toEqual({ stdout: "", stderr: "", code: 0 })
    }).pipe(env, inProject()))

  it.effect("a Codex patch the guard can't read blocks", () =>
    Effect.gen(function*() {
      const output = yield* run(["codex", "pre-edit"], patchCall("*** Begin Patch\n*** Nonsense\n*** End Patch"))
      expect(output.code).toBe(2)
      expect(output.stderr).toMatch(/^guard can't read this patch/u)
    }).pipe(env, inProject()))

  it.effect("a payload the guard can't read blocks: guard failed", () =>
    Effect.gen(function*() {
      const output = yield* run(["claude", "stop"], "{")
      expect(output.code).toBe(2)
      expect(output.stderr).toMatch(/^guard failed: /u)
      expect(output.stderr).toContain("run pnpm install and try again")
    }).pipe(env, inProject()))

  it.effect("a handler that dies renders Block, guard failed, with code 2", () =>
    Effect.gen(function*() {
      yield* run(["claude", "session-start"], payload("claude-session-start"))
      yield* (yield* Files).write("/project/src/a/index.ts", "changed\n")
      const output = yield* run(["claude", "stop"], payload("claude-stop"))
      expect(output.code).toBe(2)
      expect(output.stderr).toContain("guard failed: ")
      expect(output.stderr).toContain("the check runner broke")
    }).pipe(env, inProject(() => { throw new Error("the check runner broke") })))

  it.effect("outside a git repository, the guard says to run git init, not pnpm install", () =>
    Effect.gen(function*() {
      const output = yield* run(["claude", "stop"], payload("claude-stop"))
      expect(output.code).toBe(2)
      expect(output.stderr).toContain("guard failed: fatal: not a git repository")
      expect(output.stderr).toContain("run git init in the project")
      expect(output.stderr).not.toContain("pnpm install")
    }).pipe(env, outsideGit))

  it.effect("an invalid session id blocks: guard failed", () =>
    Effect.gen(function*() {
      const output = yield* run(["claude", "stop"], payload("claude-stop", { session_id: "../x" }))
      expect(output.code).toBe(2)
      expect(output.stderr).toContain("isn't [A-Za-z0-9_-]")
    }).pipe(env, inProject()))
})

describe("run: a continuing Stop the guard fails on", () => {
  it.effect("a handler that dies on a continuing Stop lets it through: exit 0 and an unchecked warning", () =>
    Effect.gen(function*() {
      yield* run(["claude", "session-start"], payload("claude-session-start"))
      yield* (yield* Files).write("/project/src/a/index.ts", "changed\n")
      const output = yield* run(["claude", "stop"], payload("claude-stop", { stop_hook_active: true }))
      expect(output.code).toBe(0)
      expect(output.stderr).toBe("")
      const message = JSON.parse(output.stdout)
      expect(message).toMatchObject({ systemMessage: expect.stringContaining("the check runner broke") })
      expect(message).toMatchObject({ systemMessage: expect.stringContaining("let through unchecked") })
      expect(message).toMatchObject({ systemMessage: expect.stringContaining("run pnpm install, then pnpm check and pnpm test") })
    }).pipe(env, inProject(() => { throw new Error("the check runner broke") })))

  const continuing: ReadonlyArray<readonly [string, string]> = [
    ["claude", payload("claude-stop", { stop_hook_active: true })],
    ["codex", payload("codex-stop", { stop_hook_active: true })]
  ]
  it.effect.each(continuing)("%s: outside a git repository, a continuing Stop exits 0 with an unchecked warning", ([harness, input]) =>
    Effect.gen(function*() {
      const output = yield* run([harness, "stop"], input)
      expect(output.code).toBe(0)
      expect(output.stderr).toBe("")
      expect(output.stdout.trimEnd().split("\n")).toHaveLength(1)
      const message = JSON.parse(output.stdout)
      expect(message).toMatchObject({ systemMessage: expect.stringMatching(/^guard failed: fatal: not a git repository/u) })
      expect(message).toMatchObject({ systemMessage: expect.stringContaining("This stop was let through unchecked (see /project/stuck.md).") })
      expect(message).toMatchObject({ systemMessage: expect.stringContaining("Run git init in the project") })
    }).pipe(env, outsideGit))

  it.effect("outside a git repository, a Claude Write still blocks: edits never get the stop's way out", () =>
    Effect.gen(function*() {
      const output = yield* run(["claude", "pre-edit"], toolCall("Write", { file_path: "/project/src/a/b.ts", content: "x" }))
      expect(output.code).toBe(2)
      expect(output.stderr).toContain("guard failed: fatal: not a git repository")
    }).pipe(env, outsideGit))
})

describe("run: the stuck file for a stop let through unchecked", () => {
  it.effect("a continuing Stop let through outside git writes <CLAUDE_PROJECT_DIR>/stuck.md and names it", () =>
    Effect.gen(function*() {
      const output = yield* run(["claude", "stop"], continuingStop)
      expect(output.code).toBe(0)
      const stuck = yield* readFile("/project/stuck.md")
      expect(stuck.startsWith(STUCK_TITLE)).toBe(true)
      expect(stuck).toContain("guard failed: fatal: not a git repository")
      expect(stuck).toContain("This stop was let through unchecked")
      expect(JSON.parse(output.stdout)).toMatchObject({ systemMessage: expect.stringContaining("/project/stuck.md") })
    }).pipe(withEnv({ STANDARD_OWNS: OWNS, CLAUDE_PROJECT_DIR: "/project" }), outsideGit))

  it.effect("a stuck file that exists is added to, not overwritten", () =>
    Effect.gen(function*() {
      yield* (yield* Files).write("/project/stuck.md", "earlier\n")
      expect((yield* run(["claude", "stop"], continuingStop)).code).toBe(0)
      const stuck = yield* readFile("/project/stuck.md")
      expect(stuck.startsWith("earlier")).toBe(true)
      expect(stuck).toContain("## A stop the guard couldn't check")
      expect(stuck).toContain("guard failed: fatal: not a git repository")
    }).pipe(withEnv({ STANDARD_OWNS: OWNS, CLAUDE_PROJECT_DIR: "/project" }), outsideGit))

  it.effect("an absolute STANDARD_STUCK is where the file goes", () =>
    Effect.gen(function*() {
      expect((yield* run(["claude", "stop"], continuingStop)).code).toBe(0)
      expect(yield* readFile("/elsewhere/s.md")).toContain("This stop was let through unchecked")
      expect(yield* fileExists("/project/stuck.md")).toBe(false)
    }).pipe(withEnv({ STANDARD_OWNS: OWNS, CLAUDE_PROJECT_DIR: "/project", STANDARD_STUCK: "/elsewhere/s.md" }), outsideGit))

  it.effect("a stuck file that can't be written still lets the stop through, and says so", () =>
    Effect.gen(function*() {
      const output = yield* run(["claude", "stop"], continuingStop)
      expect(output.code).toBe(0)
      expect(JSON.parse(output.stdout)).toMatchObject({
        systemMessage: expect.stringContaining("the stuck file /project/stuck.md couldn't be written")
      })
    }).pipe(withEnv({ STANDARD_OWNS: OWNS, CLAUDE_PROJECT_DIR: "/project" }), outsideGitWith(unwritable)))

  it.effect("STANDARD_STUCK naming a folder still lets the stop through, and says the file couldn't be written", () =>
    Effect.gen(function*() {
      yield* (yield* Files).write("/project/notes/a.md", "a\n")
      const output = yield* run(["claude", "stop"], continuingStop)
      expect(output.code).toBe(0)
      expect(JSON.parse(output.stdout)).toMatchObject({ systemMessage: expect.stringContaining("couldn't be written") })
    }).pipe(withEnv({ STANDARD_OWNS: OWNS, STANDARD_STUCK: "notes" }), outsideGit))

  it.effect("with the session's record, a continuing Codex Stop from a nested repository writes the stuck file under the record's root", () =>
    Effect.gen(function*() {
      yield* run(["codex", "session-start"], payload("codex-session-start"))
      yield* (yield* Files).write("/project/src/a/index.ts", "changed\n")
      const output = yield* run(["codex", "stop"], payload("codex-stop", { stop_hook_active: true, cwd: "/project/nested" }))
      expect(output.code).toBe(0)
      expect(yield* readFile("/project/stuck.md")).toContain("the check runner broke")
      expect(yield* fileExists("/project/nested/stuck.md")).toBe(false)
    }).pipe(
      env,
      Effect.provide(project({ ...files, "nested/x.ts": "x\n" }, {
        absolute: { [OWNS]: "src/**\n" },
        nested: "nested",
        check: () => { throw new Error("the check runner broke") }
      }))
    ))

  it.effect("once the guard works again, a failing stop blocks at round 1: the unchecked report isn't a give-up", () =>
    Effect.gen(function*() {
      yield* run(["claude", "session-start"], payload("claude-session-start"))
      yield* (yield* Files).write("/project/src/a/index.ts", "changed\n")
      expect((yield* run(["claude", "stop"], payload("claude-stop"))).code).toBe(2)
      expect((yield* run(["claude", "stop"], continuingStop)).code).toBe(0)
      expect(yield* readFile("/project/stuck.md")).toMatch(/^# Stuck: a stop the guard couldn't check\n\n/u)
      const output = yield* run(["claude", "stop"], payload("claude-stop"))
      expect(output.code).toBe(2)
      expect(output.stderr).toContain("Stop blocked (round 1 of 3)")
    }).pipe(env, inProject(brokenThenFailing(2))))

  it.effect("a first stop the guard fails on writes no stuck file", () =>
    Effect.gen(function*() {
      expect((yield* run(["claude", "stop"], payload("claude-stop"))).code).toBe(2)
      expect(yield* fileExists("/project/stuck.md")).toBe(false)
    }).pipe(withEnv({ STANDARD_OWNS: OWNS, CLAUDE_PROJECT_DIR: "/project" }), outsideGit))
})

describe("run: the root under Codex ignores CLAUDE_PROJECT_DIR", () => {
  /** /project is a repository; /work and /elsewhere are folders in none. */
  const withOutsiders = Effect.provide(project(files, { absolute: { [OWNS]: "src/**\n" }, notRepos: ["/work", "/elsewhere"] }))

  it.effect("a continuing Codex Stop let through outside git writes the stuck file under its cwd, not CLAUDE_PROJECT_DIR", () =>
    Effect.gen(function*() {
      const output = yield* run(["codex", "stop"], payload("codex-stop", { stop_hook_active: true, cwd: "/work" }))
      expect(output.code).toBe(0)
      expect(yield* readFile("/work/stuck.md")).toContain("This stop was let through unchecked")
      expect(yield* fileExists("/project/stuck.md")).toBe(false)
    }).pipe(withEnv({ STANDARD_OWNS: OWNS, CLAUDE_PROJECT_DIR: "/project" }), outsideGit))

  it.effect("a Codex lazy start pins the event cwd's git root, whatever CLAUDE_PROJECT_DIR names", () =>
    Effect.gen(function*() {
      const output = yield* run(["codex", "pre-edit"], patchCall("*** Begin Patch\n*** Add File: src/a/b.ts\n+x\n*** End Patch"))
      expect(output).toEqual({ stdout: "", stderr: "", code: 0 })
      expect((yield* readState(CODEX_SESSION)).root).toBe("/project")
    }).pipe(withEnv({ STANDARD_OWNS: OWNS, CLAUDE_PROJECT_DIR: "/elsewhere" }), withOutsiders))

  it.effect("a Codex edit from a folder outside git blocks, though CLAUDE_PROJECT_DIR names a repository", () =>
    Effect.gen(function*() {
      const output = yield* run(
        ["codex", "pre-edit"],
        payload("codex-apply-patch", { cwd: "/work", tool_input: { command: "*** Begin Patch\n*** Add File: x.ts\n+x\n*** End Patch" } })
      )
      expect(output.code).toBe(2)
      expect(output.stderr).toContain("not a git repository")
      expect(yield* hasState(CODEX_SESSION)).toBe(false)
    }).pipe(withEnv({ STANDARD_OWNS: OWNS, CLAUDE_PROJECT_DIR: "/project" }), withOutsiders))

  it.effect("a Claude lazy start still pins CLAUDE_PROJECT_DIR's git root over the event's cwd", () =>
    Effect.gen(function*() {
      const output = yield* run(["claude", "pre-edit"], payload("claude-write", {
        cwd: "/work",
        tool_input: { file_path: "/project/src/a/b.ts", content: "x" }
      }))
      expect(output).toEqual({ stdout: "", stderr: "", code: 0 })
      expect((yield* readState(CLAUDE_SESSION)).root).toBe("/project")
    }).pipe(withEnv({ STANDARD_OWNS: OWNS, CLAUDE_PROJECT_DIR: "/project" }), withOutsiders))
})

describe("run: Codex patches", () => {
  const owningLib = Effect.provide(project(files, { absolute: { [OWNS]: "lib/**\n" } }))

  it.effect("an Add over an existing test is blocked, as an Update of it is", () =>
    Effect.gen(function*() {
      const add = yield* run(["codex", "pre-edit"], patchCall("*** Begin Patch\n*** Add File: src/a/a.test.ts\n+it.skip()\n*** End Patch"))
      expect(add.code).toBe(2)
      expect(add.stderr).toContain("src/a/a.test.ts (Tests)")
      const update = yield* run(["codex", "pre-edit"], patchCall("*** Begin Patch\n*** Update File: src/a/a.test.ts\n@@\n-it()\n+it.skip()\n*** End Patch"))
      expect(update.code).toBe(2)
    }).pipe(env, owningLib))

  it.effect("a header with a trailing space is classified like one without", () =>
    Effect.gen(function*() {
      for (const header of ["*** Update File: tsconfig.json", "*** Update File: tsconfig.json "]) {
        const output = yield* run(["codex", "pre-edit"], patchCall(`*** Begin Patch\n${header}\n@@\n-x\n+y\n*** End Patch`))
        expect(output.code).toBe(2)
        expect(output.stderr).toContain("tsconfig.json (Config)")
      }
    }).pipe(env, owningLib))
})

describe("run: Claude edits the guard can't read", () => {
  // The review's proof: Owns lib/**, and an edit to the baseline the guard can't read went through with exit 0.
  const owningLib = Effect.provide(project(files, { absolute: { [OWNS]: "lib/**\n" } }))
  const unreadable: ReadonlyArray<readonly [string, Parameters<typeof toolCall>[1]]> = [
    ["MultiEdit", { file_path: "/project/.standard/baseline.json", edits: [{ old_string: "1", new_string: "2" }] }],
    ["Edit", { file_path: "/project/.standard/baseline.json", old_string: "1" }]
  ]
  it.effect.each(unreadable)("%s: a call whose input the guard can't read blocks with exit 2", ([tool, input]) =>
    Effect.gen(function*() {
      const output = yield* run(["claude", "pre-edit"], toolCall(tool, input))
      expect(output.code).toBe(2)
      expect(output.stderr).toMatch(new RegExp(`^guard can't read this ${tool} call: `, "u"))
    }).pipe(env, owningLib))

  it.effect("a tool that edits nothing still exits 0", () =>
    Effect.gen(function*() {
      expect(yield* run(["claude", "pre-edit"], toolCall("Read", { file_path: "/project/.standard/baseline.json" }))).toEqual({
        stdout: "",
        stderr: "",
        code: 0
      })
    }).pipe(env, owningLib))
})

describe("run: Claude's permission mode", () => {
  const person = Effect.provide(project(files))
  const write = { file_path: "/project/package.json", content: "{\"x\":1}\n" }

  it.effect("bypassing permissions, a protected edit blocks instead of asking, and nothing is recorded as asked", () =>
    Effect.gen(function*() {
      const output = yield* run(["claude", "pre-edit"], payload("claude-write", { tool_input: write, permission_mode: "bypassPermissions" }))
      expect(output.code).toBe(2)
      expect(output.stderr).toContain("Blocked: package.json (Config)")
      expect(output.stderr).toContain("Claude Code is bypassing permissions")
      expect(yield* (yield* Files).read(stateFile(CLAUDE_SESSION))).toContain("\"asked\":[]")
    }).pipe(withEnv(), person))

  it.effect("in the default mode, it asks", () =>
    Effect.gen(function*() {
      const output = yield* run(["claude", "pre-edit"], payload("claude-write", { tool_input: write, permission_mode: "default" }))
      expect(output.code).toBe(0)
      expect(JSON.parse(output.stdout)).toMatchObject({ hookSpecificOutput: { permissionDecision: "ask" } })
    }).pipe(withEnv(), person))
})

describe("run: the guard's private folder", () => {
  it.effect("records go under $XDG_RUNTIME_DIR/standard-guard when it is set, keyed by the session id alone", () =>
    Effect.gen(function*() {
      yield* run(["claude", "session-start"], payload("claude-session-start"))
      expect(yield* (yield* Files).exists(`/run/user/1000/standard-guard/${CLAUDE_SESSION}.json`)).toBe(true)
      expect(yield* (yield* Files).exists(stateFile(CLAUDE_SESSION))).toBe(false)
    }).pipe(withEnv({ XDG_RUNTIME_DIR: "/run/user/1000" }), Effect.provide(project(files))))
})

describe("run: the lazy start", () => {
  const lazy: ReadonlyArray<readonly [string, string, string]> = [
    ["claude", "pre-edit", toolCall("Write", { file_path: "/project/src/a/b.ts", content: "x" })],
    ["claude", "post-edit", payload("claude-post-write")],
    ["claude", "stop", payload("claude-stop")],
    ["codex", "pre-edit", payload("codex-apply-patch")],
    ["codex", "stop", payload("codex-stop")]
  ]
  it.effect.each(lazy)("%s %s with no state file records one first", ([harness, event, input]) =>
    Effect.gen(function*() {
      const session = harness === "claude" ? CLAUDE_SESSION : CODEX_SESSION
      expect(yield* hasState(session)).toBe(false)
      yield* run([harness, event], input)
      expect(yield* hasState(session)).toBe(true)
    }).pipe(env, inProject()))

  it.effect("a second SessionStart keeps the record: Owns and the snapshot stay fixed", () =>
    Effect.gen(function*() {
      yield* run(["claude", "session-start"], payload("claude-session-start"))
      const first = yield* (yield* Files).read(stateFile(CLAUDE_SESSION))
      yield* (yield* Files).write(OWNS, "**\n")
      yield* (yield* Files).write("/project/src/a/index.ts", "changed\n")
      yield* run(["claude", "session-start"], payload("claude-session-start", { source: "resume" }))
      expect(yield* (yield* Files).read(stateFile(CLAUDE_SESSION))).toBe(first)
    }).pipe(env, inProject()))
})
