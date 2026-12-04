import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { ConfigProvider, Effect, Layer, Schema } from "effect"
import { Files, Git } from "../../platform/index.ts"
import type { ProcessResult } from "../../platform/index.ts"
import { filesLayer, gitLayer, processLayer } from "../../platform/testing/index.ts"
import { SessionState } from "../index.ts"

/**
 * The guard's test support: the hook payloads recorded in research §7 (trimmed to the fields the adapters read, the
 * probe's folder spelt /project), an in-memory project, and the environment a caller sets.
 */

export const ROOT = "/project"
const TMP = "/tmp/guard"
export const OWNS = "/slices/slice-2.owns"

export const CLAUDE_SESSION = "996119d6-c197-4eb2-b79e-2e659866a384"
export const CODEX_SESSION = "01a23f09-ed12-7ae2-9dcf-590681c718b7"

type PayloadName =
  | "claude-session-start"
  | "claude-write"
  | "claude-edit"
  | "claude-post-write"
  | "claude-stop"
  | "codex-session-start"
  | "codex-apply-patch"
  | "codex-bash"
  | "codex-stop"

const JsonObject = Schema.Record(Schema.String, Schema.Json)
type JsonObject = typeof JsonObject.Type

/** A recorded payload, as parsed JSON. */
const recorded = (name: PayloadName): JsonObject =>
  Schema.decodeUnknownSync(JsonObject)(
    JSON.parse(readFileSync(fileURLToPath(new URL(`./payloads/${name}.json`, import.meta.url)), "utf8"))
  )

/** A recorded payload as the text a hook gets on stdin, with fields replaced or added. */
export const payload = (name: PayloadName, fields: JsonObject = {}): string => JSON.stringify({ ...recorded(name), ...fields })

/** A Claude tool call on stdin, for a tool and its input. */
export const toolCall = (toolName: string, toolInput: JsonObject, session = CLAUDE_SESSION): string =>
  payload("claude-write", { session_id: session, tool_name: toolName, tool_input: toolInput })

/** A Codex apply_patch on stdin. */
export const patchCall = (patch: string, session = CODEX_SESSION): string =>
  payload("codex-apply-patch", { session_id: session, tool_input: { command: patch } })

/** Where the guard keeps a session's record for ROOT. */
export const stateFile = (session: string): string =>
  `${TMP}/standard-guard/${createHash("sha1").update(ROOT).digest("hex")}/${session}.json`

export const readState = (session: string) =>
  Effect.gen(function*() {
    const files = yield* Files
    return Schema.decodeUnknownSync(Schema.fromJsonString(SessionState))(yield* files.read(stateFile(session)))
  })

/** Writes a project file, as an edit tool or Bash would. */
export const put = (rel: string, content: string) =>
  Effect.gen(function*() {
    yield* (yield* Files).write(`${ROOT}/${rel}`, content)
  })

/** The environment a caller sets; TMPDIR is always the fake's. */
export const withEnv = (env: Readonly<Record<string, string>> = {}) =>
  Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env: { TMPDIR: TMP, ...env } }))

/** A check whose exit codes are scripted, in order; once they run out it passes. */
export const checkExits = (...codes: ReadonlyArray<number>) => {
  const queue = [...codes]
  return (): ProcessResult => {
    const code = queue.shift() ?? 0
    return { stdout: code === 0 ? "" : `check output: error standard:forbidden-dependency\n`, stderr: "", code }
  }
}

/** A git root at ROOT whose tracked files are whatever the in-memory project holds under it now. */
const projectGit = Layer.effect(
  Git,
  Effect.gen(function*() {
    const files = yield* Files
    const base = yield* Git
    return Git.of({
      ...base,
      toplevel: () => Effect.succeed(ROOT),
      tracked: () => files.list(ROOT).pipe(Effect.orDie),
      untracked: () => Effect.succeed([])
    })
  })
).pipe(Layer.provide(gitLayer({})))

/** The project's files (paths relative to ROOT) and other absolute files, plus a scripted check. */
export const project = (
  rels: Readonly<Record<string, string>>,
  options: { readonly absolute?: Readonly<Record<string, string>>; readonly check?: () => ProcessResult } = {}
) => {
  const initial = { ...Object.fromEntries(Object.entries(rels).map(([rel, text]) => [`${ROOT}/${rel}`, text])), ...options.absolute }
  return Layer.mergeAll(
    projectGit.pipe(Layer.provideMerge(filesLayer(initial))),
    processLayer(options.check ?? checkExits())
  )
}

/** A narrow two-module map, and one widened by an edge. */
export const MAP = `${JSON.stringify({ modules: { a: { path: "src/a", mayUse: ["b"] }, b: { path: "src/b", mayUse: [] } } })}\n`
export const NARROWER = `${JSON.stringify({ modules: { a: { path: "src/a", mayUse: [] }, b: { path: "src/b", mayUse: [] } } })}\n`
export const WIDER = `${
  JSON.stringify({
    modules: { a: { path: "src/a", mayUse: ["b", "c"] }, b: { path: "src/b", mayUse: [] }, c: { path: "src/c", mayUse: [] } }
  })
}\n`
