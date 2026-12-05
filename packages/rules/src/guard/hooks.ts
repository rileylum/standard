import { Effect, Schema } from "effect"
import { Decision, GuardEvent, GuardFailed } from "./model.ts"
import type { Output } from "./model.ts"

/** What the two adapters read the same way: the payload envelope, SessionStart, Stop, and Block on stderr. */

/** Decodes the payload's JSON, failing as GuardFailed with what was wrong. */
export const payload = <A, I>(schema: Schema.Codec<A, I>, input: string): Effect.Effect<A, GuardFailed> =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(input).pipe(
    Effect.mapError((error) => new GuardFailed({ message: `the hook payload isn't what the guard expects: ${error.message}` }))
  )

const Envelope = Schema.Struct({ session_id: Schema.String, cwd: Schema.String })
const StopPayload = Schema.Struct({
  session_id: Schema.String,
  cwd: Schema.String,
  stop_hook_active: Schema.optionalKey(Schema.Boolean)
})

export const sessionStart = (input: string): Effect.Effect<GuardEvent, GuardFailed> =>
  payload(Envelope, input).pipe(Effect.map((p) => GuardEvent.SessionStart({ session: p.session_id, cwd: p.cwd })))

/** Both harnesses send stop_hook_active: true when this stop follows one a hook blocked. */
export const stopEvent = (input: string): Effect.Effect<GuardEvent, GuardFailed> =>
  payload(StopPayload, input).pipe(
    Effect.map((p) => GuardEvent.Stop({ session: p.session_id, cwd: p.cwd, continuing: p.stop_hook_active === true }))
  )

/** Exit 2 with the reason on stderr: blocks a tool call, and continues the turn on Stop, in both harnesses. */
export const blocking = (reason: string): Output => ({ stdout: "", stderr: `${reason}\n`, code: 2 })

/**
 * Exit 0 with the message as the hook's systemMessage: both harnesses let the stop through and show the message to
 * the person, not to the agent (Claude Code 2.1.337 in its view; Codex 0.169.0 in its interactive view, though
 * `codex exec` prints no hook output).
 */
const warning = (message: string): Output => ({ stdout: `${JSON.stringify({ systemMessage: message })}\n`, stderr: "", code: 0 })

/**
 * A harness's renderer: Allow exits 0 and says nothing, Block is blocking, Warn is a warning, and Ask is the
 * harness's own, told whether the harness can ask the person now (canAsk, from the PreEdit event; true for any other).
 */
export const renderWith = (ask: (reason: string, canAsk: boolean) => Output) => (decision: Decision, canAsk = true): Output =>
  Decision.$match(decision, {
    Allow: () => ({ stdout: "", stderr: "", code: 0 }),
    Block: ({ reason }) => blocking(reason),
    Ask: ({ reason }) => ask(reason, canAsk),
    Warn: ({ message }) => warning(message)
  })
