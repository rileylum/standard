import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { Files } from "../platform/index.ts"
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

const files = { "package.json": "{}\n", "src/a/index.ts": "export {}\n" }
const env = withEnv({ STANDARD_OWNS: OWNS })
const inProject = (check = () => ({ stdout: "", stderr: "", code: 0 })) =>
  Effect.provide(project(files, { absolute: { [OWNS]: "src/**\n" }, check }))
const hasState = (session: string) => Effect.flatMap(Files, (f) => f.exists(stateFile(session)))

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

  it.effect("an invalid session id blocks: guard failed", () =>
    Effect.gen(function*() {
      const output = yield* run(["claude", "stop"], payload("claude-stop", { session_id: "../x" }))
      expect(output.code).toBe(2)
      expect(output.stderr).toContain("isn't [A-Za-z0-9_-]")
    }).pipe(env, inProject()))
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
