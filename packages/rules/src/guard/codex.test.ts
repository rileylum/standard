import { describe, expect, it } from "@effect/vitest"
import { Effect, Option, Result } from "effect"
import { filesLayer } from "../platform/testing/index.ts"
import { Decision, GuardEvent, operations, parseCodex as parse, renderCodex as render } from "./index.ts"
import { CODEX_SESSION, patchCall, payload } from "./testing/index.ts"

const files = Effect.provide(filesLayer({ "/project/b.txt": "old\n" }))

describe("codex adapter: parse", () => {
  it.effect("SessionStart and Stop carry the session; Stop reads stop_hook_active", () =>
    Effect.gen(function*() {
      expect(yield* parse("session-start", payload("codex-session-start"))).toEqual(
        GuardEvent.SessionStart({ session: CODEX_SESSION, cwd: "/project" })
      )
      expect(yield* parse("stop", payload("codex-stop"))).toEqual(
        GuardEvent.Stop({ session: CODEX_SESSION, cwd: "/project", continuing: false })
      )
      expect(yield* parse("stop", payload("codex-stop", { stop_hook_active: true }))).toMatchObject({ continuing: true })
    }).pipe(files))

  it.effect("the recorded apply_patch: Add is a create with the + lines, Update an update with no next text", () =>
    Effect.gen(function*() {
      expect(yield* parse("pre-edit", payload("codex-apply-patch"))).toEqual(
        GuardEvent.PreEdit({
          session: CODEX_SESSION,
          cwd: "/project",
          edits: [
            { path: "/project/a.txt", kind: "create", next: Option.some("hi\n") },
            { path: "/project/b.txt", kind: "update", next: Option.none() }
          ],
          canAsk: false
        })
      )
    }).pipe(files))

  it.effect("Delete is a delete", () =>
    Effect.gen(function*() {
      const event = yield* parse("pre-edit", patchCall("*** Begin Patch\n*** Delete File: src/old.ts\n*** End Patch\n"))
      expect(event).toMatchObject({ edits: [{ path: "/project/src/old.ts", kind: "delete", next: Option.none() }] })
    }).pipe(files))

  it.effect("Update with Move to is a delete of the old path and a create of the new one", () =>
    Effect.gen(function*() {
      const patch = "*** Begin Patch\n*** Update File: a.ts\n*** Move to: package.json\n@@\n-x\n+y\n*** End of File\n*** End Patch"
      expect(yield* parse("pre-edit", patchCall(patch))).toMatchObject({
        edits: [
          { path: "/project/a.ts", kind: "delete", next: Option.none() },
          { path: "/project/package.json", kind: "create", next: Option.none() }
        ]
      })
    }).pipe(files))

  it.effect("header paths are trimmed, as Codex reads them: a trailing space can't dodge the policy", () =>
    Effect.gen(function*() {
      const patch = "*** Begin Patch\n*** Update File: tsconfig.json \n@@\n-x\n+y\n*** Delete File:  old.ts\n*** End Patch"
      expect(yield* parse("pre-edit", patchCall(patch))).toMatchObject({
        edits: [
          { path: "/project/tsconfig.json", kind: "update" },
          { path: "/project/old.ts", kind: "delete" }
        ]
      })
    }).pipe(files))

  it.effect("an Add or a Move onto a file that is there is an update: apply_patch writes over it", () =>
    Effect.gen(function*() {
      const add = "*** Begin Patch\n*** Add File: b.txt\n+new\n*** End Patch"
      expect(yield* parse("pre-edit", patchCall(add))).toMatchObject({
        edits: [{ path: "/project/b.txt", kind: "update", next: Option.some("new\n") }]
      })
      const move = "*** Begin Patch\n*** Update File: a.txt\n*** Move to: b.txt \n@@\n-x\n+y\n*** End Patch"
      expect(yield* parse("pre-edit", patchCall(move))).toMatchObject({
        edits: [{ path: "/project/a.txt", kind: "delete" }, { path: "/project/b.txt", kind: "update" }]
      })
    }).pipe(files))

  it.effect("a shell call edits nothing", () =>
    Effect.gen(function*() {
      expect(yield* parse("pre-edit", payload("codex-bash"))).toMatchObject({ edits: [] })
    }).pipe(files))

  it.effect("a malformed patch fails: the guard can't read it", () =>
    Effect.gen(function*() {
      const error = yield* parse("pre-edit", patchCall("*** Begin Patch\n*** Rename: a\n*** End Patch")).pipe(Effect.flip)
      expect(error.message).toContain("guard can't read this patch")
      const unterminated = yield* parse("pre-edit", patchCall("*** Begin Patch\n*** Add File: a\n+x")).pipe(Effect.flip)
      expect(unterminated.message).toContain("guard can't read this patch")
    }).pipe(files))
})

describe("operations", () => {
  it("an Add line without + is unreadable", () => {
    expect(Result.isFailure(operations("*** Begin Patch\n*** Add File: a\nx\n*** End Patch"))).toBe(true)
  })

  it("several sections in order, with blank context lines in a hunk", () => {
    const parsed = operations("*** Begin Patch\n*** Update File: a\n@@\n \n-x\n+y\n*** Add File: b\n+1\n+2\n*** End Patch")
    expect(parsed).toEqual(
      Result.succeed([{ op: "update", path: "a", to: undefined }, { op: "add", path: "b", lines: ["1", "2"] }])
    )
  })
})

describe("codex adapter: render", () => {
  it("Block and Ask both exit 2 with the reason on stderr, since Codex rejects ask", () => {
    expect(render(Decision.Block({ reason: "no" }))).toEqual({ stdout: "", stderr: "no\n", code: 2 })
    const asked = render(Decision.Ask({ reason: "sure?" }))
    expect(asked).toMatchObject({ stdout: "", code: 2 })
    expect(asked.stderr).toMatch(/^Blocked: sure\?\n/u)
    // Decision 4 (fix 2): make it yourself, or use Claude Code; never "set STANDARD_OWNS".
    expect(asked.stderr).toContain("To make the change, make it yourself, or make it in Claude Code, which asks you first.")
    expect(asked.stderr).not.toContain("STANDARD_OWNS")
    expect(asked.stderr).not.toContain("Approve")
    expect(render(Decision.Allow())).toEqual({ stdout: "", stderr: "", code: 0 })
  })

  it("Warn is exit 0 with the message as systemMessage, which Codex's own view shows the person", () => {
    expect(render(Decision.Warn({ message: "gave up" }))).toEqual({ stdout: "{\"systemMessage\":\"gave up\"}\n", stderr: "", code: 0 })
  })
})
