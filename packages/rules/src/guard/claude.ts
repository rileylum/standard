import { resolve } from "node:path"
import { Effect, Option, Schema } from "effect"
import { Files } from "../platform/index.ts"
import { blocking, payload, renderWith, sessionStart, stopEvent } from "./hooks.ts"
import { GuardEvent, GuardFailed } from "./model.ts"
import type { Edit } from "./model.ts"

/**
 * Claude Code's adapter (design 5.1): hook payloads in, GuardEvent out; Decision in, stdout, stderr and an exit code
 * out. The hooks match Edit|Write|NotebookEdit (2.1.336 has no MultiEdit tool). Every hook payload carries
 * permission_mode (research §7's recorded PreToolUse has "default"); in bypassPermissions no one is asked.
 */

const EVENTS = ["session-start", "pre-edit", "post-edit", "stop"] as const
type ClaudeEvent = typeof EVENTS[number]
export const isEvent: (event: string) => event is ClaudeEvent = Schema.is(Schema.Literals(EVENTS))

const ToolCall = Schema.Struct({
  session_id: Schema.String,
  cwd: Schema.String,
  tool_name: Schema.String,
  tool_input: Schema.Record(Schema.String, Schema.Unknown),
  permission_mode: Schema.optionalKey(Schema.String)
})

/** Claude Code bypassing permissions shows the person no prompt, so an Ask can't be one. */
const BYPASS = "bypassPermissions"

const WriteInput = Schema.Struct({ file_path: Schema.String, content: Schema.String })
const EditInput = Schema.Struct({
  file_path: Schema.String,
  old_string: Schema.String,
  new_string: Schema.String,
  replace_all: Schema.optionalKey(Schema.Boolean)
})
const NotebookInput = Schema.Struct({ notebook_path: Schema.String })

/** The text after old → new: the first occurrence, or every one with replace_all. */
export const replaced = (text: string, input: typeof EditInput.Type): Option.Option<string> => {
  const at = text.indexOf(input.old_string)
  if (input.old_string === "" || at < 0) {
    return Option.none()
  }
  return Option.some(
    input.replace_all === true
      ? text.split(input.old_string).join(input.new_string)
      : `${text.slice(0, at)}${input.new_string}${text.slice(at + input.old_string.length)}`
  )
}

const writeInput = Schema.decodeUnknownOption(WriteInput)
const editInput = Schema.decodeUnknownOption(EditInput)
const notebookInput = Schema.decodeUnknownOption(NotebookInput)

/** The edits one tool call makes; a tool that edits nothing gives none. */
const editsOf = Effect.fnUntraced(function*(call: typeof ToolCall.Type) {
  const files = yield* Files
  const write = writeInput(call.tool_input)
  if (call.tool_name === "Write" && Option.isSome(write)) {
    const path = resolve(call.cwd, write.value.file_path)
    const kind = (yield* files.exists(path)) ? "update" : "create"
    return [{ path, kind, next: Option.some(write.value.content) } satisfies Edit]
  }
  const edit = editInput(call.tool_input)
  if (call.tool_name === "Edit" && Option.isSome(edit)) {
    const path = resolve(call.cwd, edit.value.file_path)
    if (!(yield* files.exists(path))) {
      return [{ path, kind: "create", next: Option.some(edit.value.new_string) } satisfies Edit]
    }
    return [{ path, kind: "update", next: replaced(yield* files.read(path), edit.value) } satisfies Edit]
  }
  const notebook = notebookInput(call.tool_input)
  if (call.tool_name === "NotebookEdit" && Option.isSome(notebook)) {
    return [{ path: resolve(call.cwd, notebook.value.notebook_path), kind: "update", next: Option.none() } satisfies Edit]
  }
  return []
})

/** The path a tool call edited, for PostEdit. */
const editedPath = (call: typeof ToolCall.Type): ReadonlyArray<string> => {
  const path = call.tool_name === "NotebookEdit" ? call.tool_input["notebook_path"] : call.tool_input["file_path"]
  return ["Write", "Edit", "NotebookEdit"].includes(call.tool_name) && Schema.is(Schema.String)(path)
    ? [resolve(call.cwd, path)]
    : []
}

/** A Claude hook payload as a GuardEvent. */
export const parse = (event: ClaudeEvent, input: string): Effect.Effect<GuardEvent, GuardFailed, Files> => {
  switch (event) {
    case "session-start":
      return sessionStart(input)
    case "pre-edit":
      return payload(ToolCall, input).pipe(
        Effect.flatMap((call) =>
          editsOf(call).pipe(
            Effect.mapError((error) => new GuardFailed({ message: `can't read ${error.path}: ${error.message}` })),
            Effect.map((edits) =>
              GuardEvent.PreEdit({ session: call.session_id, cwd: call.cwd, edits, canAsk: call.permission_mode !== BYPASS })
            )
          )
        )
      )
    case "post-edit":
      return payload(ToolCall, input).pipe(
        Effect.map((call) => GuardEvent.PostEdit({ session: call.session_id, cwd: call.cwd, paths: editedPath(call) }))
      )
    case "stop":
      return stopEvent(input)
  }
}

/** What the person is told when Claude Code asks them. */
const APPROVE_HINT = "Approve it only if this change is meant."

/** What an Ask becomes when Claude Code bypasses permissions: no prompt would show, so it blocks. */
const BYPASS_HINT = "Claude Code is bypassing permissions, so it can't ask you about this, and it is blocked. To make " +
  "the change, make it yourself, or run Claude Code without bypassing permissions and approve the prompt."

/**
 * Block: exit 2 with the reason on stderr. Ask: Claude's permission JSON on stdout, exit 0, or a Block when Claude
 * Code can't ask (bypassing permissions). Allow: exit 0.
 */
export const render = renderWith((reason, canAsk) =>
  canAsk
    ? {
      stdout: `${
        JSON.stringify({
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "ask",
            permissionDecisionReason: `${reason} ${APPROVE_HINT}`
          }
        })
      }\n`,
      stderr: "",
      code: 0
    }
    : blocking(`Blocked: ${reason}\n${BYPASS_HINT}`)
)
