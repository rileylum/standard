import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { Files, GitFailed } from "../platform/index.ts"
import { filesLayer, gitLayer, processLayer } from "../platform/testing/index.ts"
import { run } from "./index.ts"
import {
  CLAUDE_SESSION,
  CODEX_SESSION,
  OWNS,
  patchCall,
  payload,
  project,
  stateFile,
  toolCall,
  withEnv
} from "./testing/index.ts"

const files = { "package.json": "{}\n", "src/a/index.ts": "export {}\n", "src/a/a.test.ts": "it()\n" }
const env = withEnv({ STANDARD_OWNS: OWNS })
const inProject = (check = () => ({ stdout: "", stderr: "", code: 0 })) =>
  Effect.provide(project(files, { absolute: { [OWNS]: "src/**\n" }, check }))
const hasState = (session: string) => Effect.flatMap(Files, (f) => f.exists(stateFile(session)))
const outsideGit = Effect.provide(Layer.mergeAll(
  gitLayer({
    locate: () =>
      Effect.fail(new GitFailed({ args: ["rev-parse"], message: "fatal: not a git repository (or any of the parent directories): .git" }))
  }),
  filesLayer({}),
  processLayer(() => ({ stdout: "", stderr: "", code: 0 }))
))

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
      expect(message).toMatchObject({ systemMessage: expect.stringContaining("This stop was let through unchecked.") })
      expect(message).toMatchObject({ systemMessage: expect.stringContaining("Run git init in the project") })
    }).pipe(env, outsideGit))

  it.effect("outside a git repository, a Claude Write still blocks: edits never get the stop's way out", () =>
    Effect.gen(function*() {
      const output = yield* run(["claude", "pre-edit"], toolCall("Write", { file_path: "/project/src/a/b.ts", content: "x" }))
      expect(output.code).toBe(2)
      expect(output.stderr).toContain("guard failed: fatal: not a git repository")
    }).pipe(env, outsideGit))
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
