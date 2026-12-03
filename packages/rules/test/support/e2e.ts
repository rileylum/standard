import { Effect, FileSystem, Path, Schema } from "effect"
import { Process } from "../../src/platform/index.ts"
import { packageDir } from "./paths.ts"

/**
 * The check binary, end to end: built from this package once per test run, and run as a consumer runs it (through
 * node_modules/@standard/rules) on fixture copies.
 */

/** A finding as check --format json prints it. */
const Finding = Schema.Struct({
  engine: Schema.String,
  rule: Schema.String,
  file: Schema.String,
  line: Schema.optionalKey(Schema.Int),
  col: Schema.optionalKey(Schema.Int),
  severity: Schema.String,
  message: Schema.String,
  fix: Schema.optionalKey(Schema.String),
  doc: Schema.optionalKey(Schema.String),
  adr: Schema.optionalKey(Schema.String)
})
export type Finding = typeof Finding.Type

const decodeOutput = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ findings: Schema.Array(Finding) })))

/** One run of the check binary. */
export interface Run {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

const BIN = "node_modules/@standard/rules/dist/main.js"

const build = Effect.gen(function*() {
  const proc = yield* Process
  const result = yield* proc.runBin({ pkg: "typescript", bin: "tsc" }, ["-p", "tsconfig.build.json"], packageDir)
  if (result.code !== 0) {
    return yield* Effect.die(new Error(`build failed: ${result.stdout}${result.stderr}`))
  }
}).pipe(Effect.orDie)

/** Builds the package once per test run, with the caller's Process; every check waits for it. */
export const built = Effect.runSync(Effect.cached(build))

interface CheckOptions {
  readonly ci?: boolean
  readonly bin?: string
  /** Environment variables to unset as well, such as NODE_PATH, which pnpm's bin shims set for the test runner. */
  readonly unset?: ReadonlyArray<string>
}

/**
 * Runs check in root with CI unset (or set, with ci), so the growth default doesn't follow the test runner's
 * environment.
 */
export const check = (root: string, args: ReadonlyArray<string> = [], options: CheckOptions = {}) =>
  Effect.gen(function*() {
    yield* built
    const proc = yield* Process
    const env = [...(options.ci === true ? ["CI=true"] : ["-u", "CI"]), ...(options.unset ?? []).flatMap((name) => ["-u", name])]
    const run: Run = yield* proc.run("env", [...env, process.execPath, options.bin ?? BIN, ...args], root)
    return run
  }).pipe(Effect.orDie)

/** The findings of a run with --format json. */
export const findingsOf = (run: Run): ReadonlyArray<Finding> => decodeOutput(run.stdout).findings

/** The distinct rule ids of a run with --format json, sorted. */
export const rulesOf = (run: Run): ReadonlyArray<string> =>
  [...new Set(findingsOf(run).map((finding) => `${finding.engine}:${finding.rule}`))].sort()

/** Runs git in root as a fixed identity; a failure dies with git's message. */
export const git = (root: string, args: ReadonlyArray<string>) =>
  Effect.gen(function*() {
    const proc = yield* Process
    const result = yield* proc.run("git", [
      "-c",
      "user.name=fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "commit.gpgsign=false",
      ...args
    ], root)
    if (result.code !== 0) {
      return yield* Effect.die(new Error(`git ${args.join(" ")}: ${result.stderr}`))
    }
    return result.stdout
  }).pipe(Effect.orDie)

/** Stages and commits everything in root. */
export const commitAll = (root: string, message: string) =>
  git(root, ["add", "-A"]).pipe(Effect.andThen(git(root, ["commit", "--quiet", "-m", message])))

/** Writes a file under root, creating its folders. */
export const write = (root: string, file: string, content: string) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true })
    yield* fs.writeFileString(path.join(root, file), content)
  }).pipe(Effect.orDie)

/** Appends text to a file under root. */
export const append = (root: string, file: string, content: string) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const before = yield* fs.readFileString(path.join(root, file))
    yield* fs.writeFileString(path.join(root, file), `${before}${content}`)
  }).pipe(Effect.orDie)

/** A file's text. */
export const read = (file: string) => FileSystem.FileSystem.use((fs) => fs.readFileString(file)).pipe(Effect.orDie)
