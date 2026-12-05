import { describe, expect, it } from "@effect/vitest"
import { Effect, Option } from "effect"
import { filesLayer } from "../platform/testing/index.ts"
import { Decision, GuardEvent, parseClaude as parse, renderClaude as render, replaced } from "./index.ts"
import { CLAUDE_SESSION, payload, toolCall } from "./testing/index.ts"

const files = filesLayer({ "/project/a.txt": "hi and hi\n" })

describe("claude adapter: parse", () => {
  it.effect("SessionStart gives the session and cwd", () =>
    Effect.gen(function*() {
      expect(yield* parse("session-start", payload("claude-session-start"))).toEqual(
        GuardEvent.SessionStart({ session: CLAUDE_SESSION, cwd: "/project" })
      )
    }).pipe(Effect.provide(files)))

  it.effect("a Write to a new file is a create whose next text is the content", () =>
    Effect.gen(function*() {
      expect(yield* parse("pre-edit", payload("claude-write"))).toEqual(
        GuardEvent.PreEdit({
          session: CLAUDE_SESSION,
          cwd: "/project",
          edits: [{ path: "/project/b.txt", kind: "create", next: Option.some("hi\n") }],
          canAsk: true
        })
      )
    }).pipe(Effect.provide(files)))

  it.effect("a Write to an existing file is an update", () =>
    Effect.gen(function*() {
      const event = yield* parse("pre-edit", toolCall("Write", { file_path: "/project/a.txt", content: "new\n" }))
      expect(event).toMatchObject({ edits: [{ path: "/project/a.txt", kind: "update", next: Option.some("new\n") }] })
    }).pipe(Effect.provide(files)))

  it.effect("an Edit is an update whose next text replaces the first occurrence, or every one with replace_all", () =>
    Effect.gen(function*() {
      const first = yield* parse("pre-edit", payload("claude-edit"))
      expect(first).toMatchObject({ edits: [{ path: "/project/a.txt", kind: "update", next: Option.some("bye and hi\n") }] })
      const all = yield* parse(
        "pre-edit",
        toolCall("Edit", { file_path: "/project/a.txt", old_string: "hi", new_string: "bye", replace_all: true })
      )
      expect(all).toMatchObject({ edits: [{ kind: "update", next: Option.some("bye and bye\n") }] })
    }).pipe(Effect.provide(files)))

  it.effect("a relative path is resolved against cwd; a NotebookEdit is an update with no next text", () =>
    Effect.gen(function*() {
      const event = yield* parse("pre-edit", toolCall("NotebookEdit", { notebook_path: "nb/x.ipynb", new_source: "" }))
      expect(event).toMatchObject({ edits: [{ path: "/project/nb/x.ipynb", kind: "update", next: Option.none() }] })
    }).pipe(Effect.provide(files)))

  it.effect("permission_mode bypassPermissions means the person can't be asked; any other mode, or none, means they can", () =>
    Effect.gen(function*() {
      const write = { file_path: "/project/a.txt", content: "new\n" }
      const bypass = payload("claude-write", { tool_input: write, permission_mode: "bypassPermissions" })
      expect(yield* parse("pre-edit", bypass)).toMatchObject({ canAsk: false })
      expect(yield* parse("pre-edit", payload("claude-write", { permission_mode: "default" }))).toMatchObject({ canAsk: true })
      expect(yield* parse("pre-edit", payload("claude-write"))).toMatchObject({ canAsk: true })
    }).pipe(Effect.provide(files)))

  it.effect("a tool that edits nothing gives no edits", () =>
    Effect.gen(function*() {
      expect(yield* parse("pre-edit", toolCall("Read", { file_path: "/project/a.txt" }))).toMatchObject({ edits: [] })
    }).pipe(Effect.provide(files)))

  it.effect("an edit tool whose input doesn't decode, or MultiEdit, which the guard doesn't read, fails: it can't tell what changes", () =>
    Effect.gen(function*() {
      const multi = yield* parse("pre-edit", toolCall("MultiEdit", { file_path: "/project/a.txt", edits: [] })).pipe(Effect.flip)
      expect(multi._tag).toBe("EditUnreadable")
      expect(multi.message).toMatch(/^guard can't read this MultiEdit call: /u)
      const edit = yield* parse("pre-edit", toolCall("Edit", { file_path: "/project/a.txt", old_string: "a" })).pipe(Effect.flip)
      expect(edit.message).toMatch(/^guard can't read this Edit call: /u)
      expect(edit.message).toContain("make the change with Write or Edit")
    }).pipe(Effect.provide(files)))

  it.effect("PostToolUse gives the edited path", () =>
    Effect.gen(function*() {
      expect(yield* parse("post-edit", payload("claude-post-write"))).toEqual(
        GuardEvent.PostEdit({ session: CLAUDE_SESSION, cwd: "/project", paths: ["/project/b.txt"] })
      )
    }).pipe(Effect.provide(files)))

  it.effect("Stop reads stop_hook_active as continuing", () =>
    Effect.gen(function*() {
      expect(yield* parse("stop", payload("claude-stop"))).toEqual(
        GuardEvent.Stop({ session: CLAUDE_SESSION, cwd: "/project", continuing: false })
      )
      expect(yield* parse("stop", payload("claude-stop", { stop_hook_active: true }))).toMatchObject({ continuing: true })
    }).pipe(Effect.provide(files)))

  it.effect("a payload that isn't JSON fails, saying so", () =>
    Effect.gen(function*() {
      const error = yield* parse("stop", "not json").pipe(Effect.flip)
      expect(error.message).toContain("the hook payload isn't what the guard expects")
    }).pipe(Effect.provide(files)))
})

describe("claude adapter: render", () => {
  it("Block is exit 2 with the reason on stderr", () => {
    expect(render(Decision.Block({ reason: "no" }))).toEqual({ stdout: "", stderr: "no\n", code: 2 })
  })

  it("Ask is Claude's permission JSON on stdout with exit 0, asking the person to approve only a meant change", () => {
    const output = render(Decision.Ask({ reason: "sure?" }))
    expect(output.code).toBe(0)
    expect(JSON.parse(output.stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "ask",
        permissionDecisionReason: "sure? Approve it only if this change is meant."
      }
    })
  })

  it("an Ask Claude Code can't put to the person (bypassing permissions) blocks, saying how to make the change", () => {
    const output = render(Decision.Ask({ reason: "sure?" }), false)
    expect(output).toMatchObject({ stdout: "", code: 2 })
    expect(output.stderr).toMatch(/^Blocked: sure\?\nClaude Code is bypassing permissions, so it can't ask you about this/u)
    expect(output.stderr).toContain("run Claude Code without bypassing permissions and approve the prompt")
    expect(output.stderr).not.toContain("STANDARD_OWNS")
  })

  it("Allow is exit 0 and says nothing", () => {
    expect(render(Decision.Allow())).toEqual({ stdout: "", stderr: "", code: 0 })
  })

  it("Warn is exit 0 with the message as systemMessage, which Claude Code shows the person", () => {
    expect(render(Decision.Warn({ message: "gave up" }))).toEqual({ stdout: "{\"systemMessage\":\"gave up\"}\n", stderr: "", code: 0 })
  })
})

describe("replaced", () => {
  it("an old string that isn't there gives no next text", () => {
    expect(replaced("abc", { file_path: "x", old_string: "z", new_string: "y" })).toEqual(Option.none())
  })
})
