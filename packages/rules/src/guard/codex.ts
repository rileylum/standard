import { resolve } from "node:path"
import { Effect, Option, Result, Schema } from "effect"
import { Files } from "../platform/index.ts"
import { blocking, payload, renderWith, sessionStart, stopEvent } from "./hooks.ts"
import { GuardEvent, GuardFailed, PatchUnreadable } from "./model.ts"
import type { Edit } from "./model.ts"

/**
 * Codex's adapter (design 5.1). Codex passes apply_patch's whole patch as text, so the adapter parses it: Add is a
 * create with the + lines as the next text; Update is an update whose next text is unknown; Update with Move to is a
 * delete of the old path plus a create of the new, so both ends are policed; Delete is a delete. apply_patch writes
 * an Add or a Move over a file that is there, so either is an update then. Header paths are trimmed, as Codex reads
 * them. Codex never asks.
 */

const EVENTS = ["session-start", "pre-edit", "stop"] as const
type CodexEvent = typeof EVENTS[number]
export const isEvent: (event: string) => event is CodexEvent = Schema.is(Schema.Literals(EVENTS))

const ToolCall = Schema.Struct({
  session_id: Schema.String,
  cwd: Schema.String,
  tool_name: Schema.String,
  tool_input: Schema.Struct({ command: Schema.optionalKey(Schema.Unknown) })
})
const ADD = "*** Add File: "
const UPDATE = "*** Update File: "
const MOVE = "*** Move to: "
const DELETE = "*** Delete File: "

/** One patch operation, its paths as the patch wrote them. */
type Operation =
  | { readonly op: "add"; readonly path: string; readonly lines: ReadonlyArray<string> }
  | { readonly op: "update"; readonly path: string; readonly to: string | undefined }
  | { readonly op: "delete"; readonly path: string }

/** The lines of a file section: up to the next header, which starts with "*** " but isn't "*** End of File". */
const sectionEnd = (lines: ReadonlyArray<string>, from: number): number => {
  let at = from
  while (at < lines.length && !(lines[at]?.startsWith("*** ") && lines[at] !== "*** End of File")) {
    at += 1
  }
  return at
}

const HUNK_LINE = /^(?:@@.*|[ +-].*|\*\*\* End of File|)$/u

/** One section starting at lines[at]: the operation and where the next section starts, or why it can't be read. */
const section = (lines: ReadonlyArray<string>, at: number): Result.Result<readonly [Operation, number], string> => {
  const header = lines[at] ?? ""
  const after = (marker: string) => header.slice(marker.length).trim()
  if (header.startsWith(DELETE)) {
    return Result.succeed([{ op: "delete", path: after(DELETE) }, at + 1])
  }
  if (header.startsWith(ADD)) {
    const end = sectionEnd(lines, at + 1)
    const body = lines.slice(at + 1, end)
    return body.every((line) => line.startsWith("+"))
      ? Result.succeed([{ op: "add", path: after(ADD), lines: body.map((line) => line.slice(1)) }, end])
      : Result.fail(`a line of ${after(ADD)} doesn't start with +`)
  }
  if (header.startsWith(UPDATE)) {
    const moved = lines[at + 1]?.startsWith(MOVE) === true ? lines[at + 1]?.slice(MOVE.length).trim() : undefined
    const start = at + (moved === undefined ? 1 : 2)
    const end = sectionEnd(lines, start)
    return lines.slice(start, end).every((line) => HUNK_LINE.test(line))
      ? Result.succeed([{ op: "update", path: after(UPDATE), to: moved }, end])
      : Result.fail(`a hunk line of ${after(UPDATE)} isn't context, +, - or @@`)
  }
  return Result.fail(`unexpected line ${JSON.stringify(header)}`)
}

/** The patch's operations, or why it can't be read. */
export const operations = (patch: string): Result.Result<ReadonlyArray<Operation>, string> => {
  const lines = patch.replaceAll("\r\n", "\n").replace(/\n+$/u, "").split("\n")
  if (lines[0]?.trim() !== "*** Begin Patch" || lines.at(-1)?.trim() !== "*** End Patch") {
    return Result.fail("it doesn't start with *** Begin Patch and end with *** End Patch")
  }
  const body = lines.slice(1, -1)
  const found: Array<Operation> = []
  for (let at = 0; at < body.length;) {
    const next = section(body, at)
    if (Result.isFailure(next)) {
      return Result.fail(next.failure)
    }
    found.push(next.success[0])
    at = next.success[1]
  }
  return Result.succeed(found)
}

/** A create, or an update when apply_patch would write over a file that is there. */
const written = Effect.fnUntraced(function*(path: string, next: Option.Option<string>) {
  const there = yield* (yield* Files).exists(path)
  const edit: Edit = { path, kind: there ? "update" : "create", next }
  return edit
})

const edits = (cwd: string, operation: Operation) => {
  const path = resolve(cwd, operation.path)
  switch (operation.op) {
    case "add":
      return written(path, Option.some(`${operation.lines.join("\n")}\n`)).pipe(Effect.map((edit) => [edit]))
    case "delete":
      return Effect.succeed<ReadonlyArray<Edit>>([{ path, kind: "delete", next: Option.none() }])
    case "update":
      return operation.to === undefined
        ? Effect.succeed<ReadonlyArray<Edit>>([{ path, kind: "update", next: Option.none() }])
        : written(resolve(cwd, operation.to), Option.none()).pipe(
          Effect.map((edit): ReadonlyArray<Edit> => [{ path, kind: "delete", next: Option.none() }, edit])
        )
  }
}

const preEdit = (call: typeof ToolCall.Type): Effect.Effect<GuardEvent, GuardFailed | PatchUnreadable, Files> => {
  const patch = call.tool_input.command
  const event = (found: ReadonlyArray<Edit>) =>
    GuardEvent.PreEdit({ session: call.session_id, cwd: call.cwd, edits: found, canAsk: false })
  if (call.tool_name !== "apply_patch") {
    return Effect.succeed(event([]))
  }
  const parsed = Schema.is(Schema.String)(patch) ? operations(patch) : Result.fail("it has no patch text")
  return Result.match(parsed, {
    onFailure: (why) => Effect.fail(new PatchUnreadable({ message: `guard can't read this patch: ${why}` })),
    onSuccess: (ops) =>
      Effect.forEach(ops, (op) => edits(call.cwd, op)).pipe(
        Effect.mapError((error) => new GuardFailed({ message: `can't read ${error.path}: ${error.message}` })),
        Effect.map((found) => event(found.flat()))
      )
  })
}

/** A Codex hook payload as a GuardEvent. */
export const parse = (event: CodexEvent, input: string): Effect.Effect<GuardEvent, GuardFailed | PatchUnreadable, Files> => {
  switch (event) {
    case "session-start":
      return sessionStart(input)
    case "pre-edit":
      return payload(ToolCall, input).pipe(Effect.flatMap(preEdit))
    case "stop":
      return stopEvent(input)
  }
}

/** Codex can't ask, so an Ask blocks, and the person is told the two ways to make the change. */
const NO_ASK_HINT = "Codex can't ask for approval, so this is blocked. To make the change, make it yourself, or make " +
  "it in Claude Code, which asks you first."

/** Block and Ask (which Codex rejects) both exit 2 with the reason on stderr; Allow exits 0. */
export const render = renderWith((reason) => blocking(`Blocked: ${reason}\n${NO_ASK_HINT}`))
