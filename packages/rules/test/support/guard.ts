import { Context, Effect, FileSystem, Layer, Schema, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { read } from "./e2e.ts"
import { renderSkeleton } from "./skeleton.ts"

/**
 * The guard's hooks run as a harness runs them, in a project rendered from the template: the project and a temp
 * folder as services, the hook runner, and the payloads the harnesses send.
 */

/** The project rendered from the template and installed: one per test file that provides its layer. */
export class Project extends Context.Service<Project, string>()("test-support/Project") {
  static readonly layer = Layer.effect(Project, renderSkeleton())
}

/** A folder outside the project for the guard's session records (TMPDIR) and the Owns files it reads. */
export class GuardTemp extends Context.Service<GuardTemp, string>()("test-support/GuardTemp") {
  static readonly layer = Layer.effect(GuardTemp, FileSystem.FileSystem.use((fs) => fs.makeTempDirectoryScoped({ prefix: "standard-guard-" })).pipe(Effect.orDie))
}

type Harness = "claude" | "codex"
type HookEvent = "SessionStart" | "PreToolUse" | "PostToolUse" | "Stop"

/** The guard's settings (design 5.4) a hook call passes; an empty value counts as unset. */
interface GuardEnv {
  readonly owns?: ReadonlyArray<string>
  readonly check?: string
  /** The session's folder: the harness runs the hook there and sends it as the payload's cwd (the project unless given). */
  readonly cwd?: string
  /** Claude's CLAUDE_PROJECT_DIR, the folder its session started in: the project unless given. */
  readonly projectDir?: string
}

const HOOK_FILES: Record<Harness, string> = { claude: ".claude/settings.json", codex: ".codex/hooks.json" }

const decodeHookFile = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({
  hooks: Schema.Record(Schema.String, Schema.Array(Schema.Struct({ hooks: Schema.Array(Schema.Struct({ command: Schema.String })) })))
})))

/** The command the rendered hook file runs for an event: the first hook of its first group. */
const hookCommand = (root: string, harness: Harness, event: HookEvent) =>
  Effect.gen(function*() {
    const parsed = decodeHookFile(yield* read(`${root}/${HOOK_FILES[harness]}`))
    const command = parsed.hooks[event]?.[0]?.hooks[0]?.command
    if (command === undefined) {
      return yield* Effect.die(new Error(`${HOOK_FILES[harness]} has no ${event} hook`))
    }
    return command
  })

const collect = (stream: Stream.Stream<Uint8Array, unknown>) => stream.pipe(Stream.decodeText(), Stream.mkString)

/**
 * Runs the rendered hook file's command for an event as the harness does: sh -c in the session's folder (the project
 * unless given), the payload on stdin, CLAUDE_PROJECT_DIR set for Claude, and the guard's settings in the environment
 * (STANDARD_CHECK=true unless given); Codex runs get CLAUDE_PROJECT_DIR empty, never the caller's.
 */
export const hook = (harness: Harness, event: HookEvent, payload: object, env: GuardEnv = {}) =>
  Effect.gen(function*() {
    const root = yield* Project
    const temp = yield* GuardTemp
    const fs = yield* FileSystem.FileSystem
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    let owns = ""
    if (env.owns !== undefined) {
      // Read once, at the session's start, so a later scenario may rewrite it.
      owns = `${temp}/owns.txt`
      yield* fs.writeFileString(owns, `${env.owns.join("\n")}\n`)
    }
    const vars = {
      // The guard's records go in a private folder under TMPDIR, the runner's XDG_RUNTIME_DIR left out.
      TMPDIR: temp,
      XDG_RUNTIME_DIR: "",
      STANDARD_OWNS: owns,
      STANDARD_CHECK: env.check ?? "true",
      STANDARD_STUCK: "",
      STANDARD_STOP_ROUNDS: ""
    }
    const cwd = env.cwd ?? root
    const input = Stream.make(new TextEncoder().encode(JSON.stringify({ cwd, hook_event_name: event, ...payload })))
    return yield* Effect.scoped(Effect.gen(function*() {
      const handle = yield* spawner.spawn(
        ChildProcess.make("sh", ["-c", yield* hookCommand(root, harness, event)], {
          cwd,
          // Codex sets no CLAUDE_PROJECT_DIR; an empty value (read as unset) keeps the caller's, such as a Claude
          // session's, from reaching the guard.
          env: { ...vars, CLAUDE_PROJECT_DIR: harness === "claude" ? env.projectDir ?? root : "" },
          extendEnv: true,
          stdin: input
        })
      )
      const ended = { stdout: collect(handle.stdout), stderr: collect(handle.stderr), code: Effect.map(handle.exitCode, Number) }
      return yield* Effect.all(ended, { concurrency: "unbounded" })
    }))
  }).pipe(Effect.orDie)

/** Payloads as research §7 recorded them, trimmed to what the guard reads; cwd and hook_event_name are added by hook. */
export const claudeWrite = (session: string, root: string, file: string) => ({
  session_id: session,
  tool_name: "Write",
  tool_input: { file_path: `${root}/${file}`, content: "{}\n" }
})
export const codexUpdate = (session: string, file: string) => ({
  session_id: session,
  tool_name: "apply_patch",
  tool_input: { command: `*** Begin Patch\n*** Update File: ${file}\n@@\n-{\n+{ \n*** End Patch` }
})
export const sessionStart = (session: string) => ({ session_id: session, source: "startup" })
export const stopping = (session: string, continuing = false) => ({ session_id: session, stop_hook_active: continuing })
