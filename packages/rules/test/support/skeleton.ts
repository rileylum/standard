import { request } from "node:http"
import { createServer } from "node:net"
import { Config, Effect, FileSystem, Path, Schedule, Schema } from "effect"
import type { Scope } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { Process } from "../../src/platform/index.ts"
import { git } from "./e2e.ts"
import { packageDir } from "./paths.ts"

/**
 * The template, end to end: rendered with Copier from a temp clone of this repo, installed for real (npm, and
 * @standard/rules as a git dependency of that clone), and run as a project's developer runs it.
 */

/** The project name every skeleton test renders with; the scope of its packages is @probe-app. */
export const SKELETON_NAME = "probe-app"

const COPIER = ["--from", "copier==9.19.1", "copier"]
const NO_UVX = "install uv (https://docs.astral.sh/uv/) to run the template tests"

const decodeAddress = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }))
const decodeVersion = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ version: Schema.String })))

/** The tag a render pins: v plus this package's version. */
export const skeletonTag: Effect.Effect<string, never, FileSystem.FileSystem> = Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const { version } = decodeVersion(yield* fs.readFileString(`${packageDir}/package.json`))
  return `v${version}`
}).pipe(Effect.orDie)

/**
 * The folder renders go in: STANDARD_TEST_DIR, or standard-test/ in the user's cache (XDG_CACHE_HOME, or ~/.cache).
 * Not /tmp: one installed render is tens of thousands of files, and /tmp is often a tmpfs with few inodes.
 */
const renderBase = Effect.gen(function*() {
  const path = yield* Path.Path
  const chosen = yield* Config.String("STANDARD_TEST_DIR").pipe(Config.withDefault(""))
  if (chosen !== "") {
    return path.resolve(chosen)
  }
  const home = yield* Config.String("HOME")
  const cache = yield* Config.String("XDG_CACHE_HOME").pipe(Config.withDefault(path.join(home, ".cache")))
  return path.join(path.resolve(cache), "standard-test")
}).pipe(Effect.orDie)

/**
 * Dies unless dir is outside every git repo and pnpm workspace, so a render is a project of its own: git would
 * otherwise see the outer repo, and pnpm the outer workspace.
 */
const assertStandalone = (dir: string) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const process = yield* Process
    const inRepo = yield* process.run("git", ["rev-parse", "--is-inside-work-tree"], dir)
    const workspaceAt = (folder: string): Effect.Effect<string | undefined, unknown> =>
      fs.exists(path.join(folder, "pnpm-workspace.yaml")).pipe(
        Effect.flatMap((found) =>
          found ? Effect.succeed(folder) : path.dirname(folder) === folder ? Effect.succeed(undefined) : workspaceAt(path.dirname(folder))
        )
      )
    const workspace = yield* workspaceAt(dir)
    if (inRepo.code === 0 || workspace !== undefined) {
      return yield* Effect.die(
        new Error(`${dir} is inside ${inRepo.code === 0 ? "a git repo" : `the pnpm workspace at ${workspace}`}: set STANDARD_TEST_DIR to a folder outside both`)
      )
    }
  }).pipe(Effect.orDie)

/** Runs a command in cwd; a non-zero exit dies with its output, so a failing step names itself. */
const step = (cmd: string, args: ReadonlyArray<string>, cwd: string) =>
  Effect.gen(function*() {
    const process = yield* Process
    const result = yield* process.run(cmd, args, cwd)
    if (result.code !== 0) {
      return yield* Effect.die(new Error(`${cmd} ${args.join(" ")}: ${result.stdout}${result.stderr}`))
    }
    return result.stdout
  }).pipe(Effect.orDie)

/** The tag in the clone: HEAD keeps it if it already has it; otherwise it is made (or moved) to HEAD. */
const tagHead = (clone: string, tag: string) =>
  Effect.gen(function*() {
    const atHead = yield* git(clone, ["tag", "--points-at", "HEAD"])
    if (!atHead.split("\n").includes(tag)) {
      yield* git(clone, ["-c", "tag.gpgsign=false", "tag", "--force", "--annotate", "-m", tag, tag])
    }
  })

/**
 * Renders the template from the repo's committed HEAD into a temp folder under the render base (not /tmp), then runs git init, a commit and
 * pnpm install there, and returns the project's root. The clone and the project are removed when the scope closes.
 */
export const renderSkeleton = (): Effect.Effect<string, never, FileSystem.FileSystem | Path.Path | Process | Scope.Scope> =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const process = yield* Process
    const uv = yield* process.run("uvx", ["--version"], packageDir).pipe(Effect.orElseSucceed(() => undefined))
    if (uv?.code !== 0) {
      return yield* Effect.die(new Error(NO_UVX))
    }

    const base = yield* renderBase
    yield* fs.makeDirectory(base, { recursive: true })
    yield* assertStandalone(base)
    const temp = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ directory: base, prefix: "standard-skeleton-" }))
    const clone = path.join(temp, "standard")
    const root = path.join(temp, SKELETON_NAME)
    const tag = yield* skeletonTag

    yield* step("git", ["clone", "--quiet", path.resolve(packageDir, "../.."), clone], temp)
    yield* tagHead(clone, tag)
    yield* step("uvx", [
      ...COPIER,
      "copy",
      "--defaults",
      "--quiet",
      "-r",
      tag,
      "--data",
      `project_name=${SKELETON_NAME}`,
      "--data",
      `standard_source=git+file://${clone}`,
      clone,
      root
    ], temp)

    yield* git(root, ["init", "--quiet", "--initial-branch=main"])
    yield* git(root, ["add", "-A"])
    yield* git(root, ["commit", "--quiet", "-m", "copier copy"])
    yield* step("pnpm", ["install", "--reporter=silent"], root)
    return root
  }).pipe(Effect.orDie)

/** A TCP port nothing is listening on right now. */
export const freePort: Effect.Effect<number> = Effect.callback<unknown>((resume) => {
  const server = createServer()
  server.listen(0, () => {
    const address = server.address()
    server.close(() => resume(Effect.succeed(address)))
  })
}).pipe(Effect.map((address) => decodeAddress(address).port))

/**
 * Whether this machine has an IPv6 loopback: a server can listen on [::1]:0. Probed once per test file that loads
 * this module; the ::1 tests skip without it (many containers and CI runners have no ::1).
 */
export const ipv6Loopback: boolean = await Effect.runPromise(
  Effect.callback<boolean>((resume) => {
    const server = createServer()
    server.once("error", () => resume(Effect.succeed(false)))
    server.listen(0, "::1", () => server.close(() => resume(Effect.succeed(true))))
  })
)

/**
 * What runOnce, runUntilOk and startProcess change in a rendered project's commands: Claude Code's and Codex's
 * agent markers, Codex's sandbox network marker and a medrengard child's guard settings removed, NO_COLOR=1 added.
 * vitest (std-env) treats AI_AGENT, CLAUDECODE, CLAUDE_CODE, CODEX_SANDBOX and CODEX_THREAD_ID as an agent and
 * switches reporter (other agents it detects are not covered); the template's socket tests skip on
 * CODEX_SANDBOX_NETWORK_DISABLED, so a run here runs them whatever the outer shell holds; the project's guard would
 * read the STANDARD_* four; NO_COLOR keeps vitest's output plain.
 * The caller's own pairs go on top, so a caller can still set CI=true or anything else. One list in two forms:
 * env(1)'s arguments (projectEnv) and the spawner's env (spawnEnv).
 */
const removed: ReadonlyArray<string> = [
  "AI_AGENT",
  "CLAUDECODE",
  "CLAUDE_CODE",
  "CODEX_SANDBOX",
  "CODEX_SANDBOX_NETWORK_DISABLED",
  "CODEX_THREAD_ID",
  "STANDARD_OWNS",
  "STANDARD_CHECK",
  "STANDARD_STUCK",
  "STANDARD_STOP_ROUNDS"
]
const added = { NO_COLOR: "1" }

const assignments = (env: Record<string, string>): ReadonlyArray<string> =>
  Object.entries(env).map(([name, value]) => `${name}=${value}`)

/** The change as env(1)'s arguments, for runOnce and runUntilOk: -u for each removed name, then the added pairs. */
const projectEnv: ReadonlyArray<string> = [...removed.flatMap((name) => ["-u", name]), ...assignments(added)]

/** env(1)'s arguments for a command in a rendered project: projectEnv, then the caller's pairs, then the command. */
const inProject = (cmd: string, args: ReadonlyArray<string>, env: Record<string, string>): ReadonlyArray<string> => [
  ...projectEnv,
  ...assignments(env),
  cmd,
  ...args
]

/**
 * The change as the spawner's env, for startProcess with extendEnv: true: each removed name undefined (the spawner
 * deletes it from the inherited environment), then the added pairs, then the caller's.
 */
const spawnEnv = (env: Record<string, string>) => ({
  ...Object.fromEntries(removed.map((name) => [name, undefined])),
  ...added,
  ...env
})

/**
 * Starts a long-running command with extra environment variables (through spawnEnv, on top of the change); it is
 * killed when the scope closes. Spawned directly, not through env(1), so a missing executable fails here with ENOENT
 * instead of in an env(1) whose exit nobody reads.
 */
export const startProcess = (
  cmd: string,
  args: ReadonlyArray<string>,
  cwd: string,
  env: Record<string, string>
): Effect.Effect<void, never, ChildProcessSpawner.ChildProcessSpawner | Scope.Scope> =>
  Effect.gen(function*() {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    yield* spawner.spawn(ChildProcess.make(cmd, args, { cwd, env: spawnEnv(env), extendEnv: true }))
  }).pipe(Effect.orDie)

/**
 * Runs a command once with extra environment variables (after projectEnv) and returns how it ended: the exit code
 * and its output.
 */
export const runOnce = (cmd: string, args: ReadonlyArray<string>, cwd: string, env: Record<string, string> = {}) =>
  Effect.gen(function*() {
    const process = yield* Process
    return yield* process.run("env", inProject(cmd, args, env), cwd)
  }).pipe(Effect.orDie)

/** A raw request to a local server: its status, or "closed" when the server closed the connection without one. */
interface RawPost {
  readonly path: string
  readonly headers: Record<string, string>
  readonly body: string
  /** Sent in two chunks with no Content-Length. */
  readonly chunked?: boolean
  /** The address to connect to: 127.0.0.1 unless set (postStatus), or localhost (postText). */
  readonly address?: string
  /** POST unless set (postText only). */
  readonly method?: string
}

export const postStatus = (port: string, { address, body, chunked, headers, path }: RawPost): Effect.Effect<number | "closed"> =>
  Effect.callback<number | "closed">((resume) => {
    const req = request({ host: address ?? "127.0.0.1", port, path, method: "POST", headers }, (response) => {
      response.resume()
      resume(Effect.succeed(response.statusCode ?? 0))
    })
    req.on("error", () => resume(Effect.succeed("closed")))
    if (chunked === true) {
      // Two writes and no Content-Length: sent chunked, so the server can only find the size by reading.
      req.write(body.slice(0, body.length / 2))
      req.end(body.slice(body.length / 2))
    } else {
      req.end(body)
    }
  })

/** A response as postText reads it: status, headers (lower-case names) and body. */
interface TextResponse {
  readonly status: number
  readonly headers: Readonly<Record<string, string | ReadonlyArray<string> | undefined>>
  readonly body: string
}

/**
 * A POST (or another method) to localhost, as a browser on the page's URL sends it (either address family), with its
 * status, headers and body; fails when nothing answers, so it can be retried while the server starts.
 */
export const postText = (port: string, { address, body, headers, method, path }: RawPost) =>
  Effect.callback<TextResponse, string>((resume) => {
    const req = request({ host: address ?? "localhost", port, path, method: method ?? "POST", headers }, (response) => {
      const chunks: Array<Buffer> = []
      response.on("data", (chunk: Buffer) => chunks.push(chunk))
      response.on("end", () =>
        resume(Effect.succeed({
          status: response.statusCode ?? 0,
          headers: response.headers,
          body: Buffer.concat(chunks).toString("utf8")
        })))
    })
    req.on("error", (error) => resume(Effect.fail(`${method ?? "POST"} ${path} on ${port}: ${error.message}`)))
    req.end(body)
  })

/**
 * Runs a command with extra environment variables (after projectEnv) until it exits 0, for a client while its server
 * starts; returns stdout.
 */
export const runUntilOk = (cmd: string, args: ReadonlyArray<string>, cwd: string, env: Record<string, string>) =>
  Effect.gen(function*() {
    const process = yield* Process
    const result = yield* process.run("env", inProject(cmd, args, env), cwd)
    if (result.code !== 0) {
      return yield* Effect.fail(`${cmd} ${args.join(" ")}: ${result.stdout}${result.stderr}`)
    }
    return result.stdout
  }).pipe(Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 40 }), Effect.orDie)
