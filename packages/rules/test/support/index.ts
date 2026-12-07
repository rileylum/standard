import { NodeServices } from "@effect/platform-node"
import { Config, Effect, FileSystem, Layer, Path } from "effect"
import type { Scope } from "effect"
import { layer as platformLayer, Process } from "../../src/platform/index.ts"
import type { ProcessResult } from "../../src/platform/index.ts"
import { fixturesDir, packageDir } from "./paths.ts"

export { append, check, commitAll, findingsOf, git, read, rulesOf, write } from "./e2e.ts"
export type { Finding, Run } from "./e2e.ts"
export { fixturesDir, packageDir } from "./paths.ts"
export { claudeWrite, codexUpdate, GuardTemp, hook, Project, sessionStart, stopping } from "./guard.ts"
export { freePort, ipv6Loopback, postStatus, postText, renderSkeleton, runOnce, runUntilOk, SKELETON_NAME, skeletonTag, startProcess } from "./skeleton.ts"

/** The real platform plus Node's FileSystem and Path, for test:real. */
export const realLayer = Layer.mergeAll(platformLayer, NodeServices.layer)

/** Packages a fixture resolves from this package's own install, as a consumer's install would provide them. */
const linkedPackages = ["effect", "typescript", "@types/node"]

const git = (root: string, args: ReadonlyArray<string>) =>
  Effect.gen(function*() {
    const process = yield* Process
    const result = yield* process.run("git", args, root)
    if (result.code !== 0) {
      return yield* Effect.die(new Error(`git ${args.join(" ")}: ${result.stderr}`))
    }
    return result.stdout
  })

/**
 * Copies a fixture into a temp git repo (one commit on main) and returns its root; the folder is removed when
 * the scope closes. A violation fixture is laid over fixtures/clean, so it holds only the files it changes.
 * node_modules/@standard/rules links to this package, and effect, typescript and @types/node to its install.
 */
export const copyFixture = (
  name: string
): Effect.Effect<string, never, FileSystem.FileSystem | Path.Path | Process | Scope.Scope> =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "standard-fixture-" }))

    yield* fs.copy(path.join(fixturesDir, "clean"), root)
    if (name !== "clean") {
      yield* fs.copy(path.join(fixturesDir, name), root, { overwrite: true })
    }

    yield* fs.makeDirectory(path.join(root, "node_modules/@standard"), { recursive: true })
    yield* fs.makeDirectory(path.join(root, "node_modules/@types"), { recursive: true })
    yield* fs.symlink(packageDir, path.join(root, "node_modules/@standard/rules"))
    for (const pkg of linkedPackages) {
      const target = yield* fs.realPath(path.join(packageDir, "node_modules", pkg))
      yield* fs.symlink(target, path.join(root, "node_modules", pkg))
    }

    yield* git(root, ["init", "--quiet", "--initial-branch=main"])
    yield* git(root, ["add", "-A"])
    yield* git(root, [
      "-c",
      "user.name=fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--quiet",
      "-m",
      `fixture ${name}`
    ])
    return root
  }).pipe(Effect.orDie)

/** Where a recording keeps the fixture root, so recordings don't depend on the temp folder. */
export const RECORDED_ROOT = "/fixture"

/** A tool run as stored in an acl module's testing/recordings. */
interface Recording extends ProcessResult {
  readonly fixture: string
}

/** Whether test:real should rewrite recordings from the real tools (RECORD=1). */
export const recording: boolean = Effect.runSync(
  Effect.gen(function*() {
    return yield* Config.String("RECORD").pipe(Config.withDefault(""), Config.map((value) => value === "1"))
  })
)

const stripRoot = (root: string) => (text: string) => text.split(root).join(RECORDED_ROOT)

/** Stores a real run with its temp root replaced by RECORDED_ROOT. */
export const saveRecording = (file: string, fixture: string, result: ProcessResult, root: string) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const strip = stripRoot(root)
    const stored: Recording = { fixture, code: result.code, stdout: strip(result.stdout), stderr: strip(result.stderr) }
    yield* fs.writeFileString(file, `${JSON.stringify(stored, null, 2)}\n`)
  }).pipe(Effect.orDie)
