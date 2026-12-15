import { join } from "node:path"
import { expect } from "@effect/vitest"
import { Effect, FileSystem, Schema } from "effect"
import { parse, stringify } from "yaml"
import { fileURLToPath } from "node:url"
import { Files, Process } from "../../platform/index.ts"

/**
 * The real tests' project: the built command on a small project of its own, with git, pnpm, systemd, fallow and
 * vitest, and what a run of it left behind.
 */

/** This package's folder. */
const packageDir = fileURLToPath(new URL("../../../", import.meta.url)).replace(/\/$/u, "")

/** Who the fixture's commits are by: git reads it from the environment. */
const IDENTITY = ["GIT_AUTHOR_NAME=fixture", "GIT_AUTHOR_EMAIL=fixture@example.invalid", "GIT_COMMITTER_NAME=fixture", "GIT_COMMITTER_EMAIL=fixture@example.invalid"]

/** git in root, unsigned and as the fixture: its stdout; a failure ends the test. */
const git = (root: string, args: ReadonlyArray<string>) =>
  Effect.flatMap(Process, (process) => process.run("env", [...IDENTITY, "git", "-c", "commit.gpgsign=false", ...args], root)).pipe(
    Effect.flatMap(({ code, stderr, stdout }) => (code === 0 ? Effect.succeed(stdout) : Effect.die(new Error(`git ${args.join(" ")}: ${stderr}`)))),
    Effect.orDie
  )

/** Stages and commits everything in root. */
export const commitAll = (root: string, message: string) => Effect.andThen(git(root, ["add", "--all"]), git(root, ["commit", "-q", `--message=${message}`]))

/** The file's text. */
export const read = (file: string) => Effect.flatMap(Files, (files) => files.read(file)).pipe(Effect.orDie)

const write = (root: string, file: string, text: string) => Effect.flatMap(Files, (files) => files.write(join(root, file), text)).pipe(Effect.orDie)

export const MAIN = join(packageDir, "dist/mutants/main.js")

export const exec = Effect.fnUntraced(function*(cmd: string, args: ReadonlyArray<string>, cwd: string) {
  return yield* (yield* Process).run(cmd, args, cwd)
})

export const folder = Effect.flatMap(Files, (files) => Effect.flatMap(files.tempDirectory, files.realPath))

export const writeAll = (root: string, files: Readonly<Record<string, string>>) =>
  Effect.forEach(Object.entries(files), ([file, text]) => write(root, file, text), { discard: true })

/** Whether a user systemd answers here: the cases about processes in a session of their own need one. */
export const hasUserSystemd = Effect.map(
  Effect.orElseSucceed(exec("systemctl", ["--user", "is-system-running"], "/"), () => ({ stdout: "", stderr: "", code: 1 })),
  ({ stdout }) => /^(?:initializing|starting|running|degraded|maintenance)$/u.test(stdout.trim())
)

const Dependency = Schema.Struct({ specifier: Schema.String, version: Schema.String })
const Lockfile = Schema.StructWithRest(
  Schema.Struct({
    importers: Schema.Struct({
      ".": Schema.Struct({ devDependencies: Schema.Struct({ vitest: Dependency }) }),
      "packages/rules": Schema.Struct({ dependencies: Schema.Struct({ fallow: Dependency }) })
    })
  }),
  [Schema.Record(Schema.String, Schema.Json)]
)

/**
 * A repository with one commit and two dependencies, this repository's vitest and fallow 3.52.0. It installs offline
 * anywhere this repository is installed: its lockfile is this one's, cut down to those two, and it uses the same store.
 * It has a git hook that leaves a file in it after any checkout, and a remote that a push would go to.
 */
export const project = Effect.gen(function*() {
  const root = yield* folder
  const repository = join(packageDir, "../..")
  const lockfile = yield* Schema.decodeUnknownEffect(Lockfile)(parse(yield* read(join(repository, "pnpm-lock.yaml"))))
  const { vitest } = lockfile.importers["."].devDependencies
  const { fallow } = lockfile.importers["packages/rules"].dependencies
  const store = yield* exec("pnpm", ["store", "path"], repository)
  yield* writeAll(root, {
    ".gitignore": "node_modules\n",
    ".npmrc": `store-dir=${store.stdout.trim()}\n`,
    "package.json": JSON.stringify({ private: true, type: "module", devDependencies: { fallow: fallow.specifier, vitest: vitest.specifier } }),
    "pnpm-lock.yaml": stringify({ ...lockfile, importers: { ".": { devDependencies: { fallow, vitest } } } })
  })
  const installed = yield* exec("pnpm", ["install", "--offline"], root)
  expect(installed.code, installed.stdout).toBe(0)
  yield* git(root, ["init", "--quiet", "--initial-branch=main"])
  yield* commitAll(root, "base")
  yield* write(root, ".git/hooks/post-checkout", `#!/bin/sh\ntouch "${root}/hook-ran"\n`)
  yield* exec("chmod", ["+x", ".git/hooks/post-checkout"], root)
  yield* git(root, ["remote", "add", "origin", "https://example.invalid/project.git"])
  return root
})

/** What git says of a repository that a run must not change: its refs, its own config and its status. */
const gitOf = Effect.fnUntraced(function*(root: string) {
  return {
    refs: yield* git(root, ["for-each-ref"]),
    config: yield* git(root, ["config", "--local", "--list"]),
    status: yield* git(root, ["status", "--porcelain", "--ignored"])
  }
})

/**
 * Runs mutants on root's last commit and gives what it printed and what it left behind. env is more of its
 * environment (NAME=value), and temporary its temporary folder, a new one unless given.
 */
export const mutantsOn = Effect.fnUntraced(function*(
  root: string,
  flags: ReadonlyArray<string> = [],
  { env = [], temporary: given }: { readonly env?: ReadonlyArray<string>; readonly temporary?: string } = {}
) {
  const temporary = given ?? (yield* folder)
  const before = yield* gitOf(root)
  const command = ["node", MAIN, "--base", "HEAD~1", "--format", "json", ...flags]
  const { code, stderr, stdout } = yield* exec("env", [`TMPDIR=${temporary}`, ...env, ...command], root)
  const processes = yield* exec("ps", ["-A", "-o", "args="], root)
  const left = {
    git: yield* gitOf(root),
    // Node's compile cache, which pnpm turns on, is pnpm's to keep.
    files: (yield* (yield* FileSystem.FileSystem).readDirectory(temporary)).filter((name) => name !== "node-compile-cache"),
    processes: processes.stdout.split("\n").filter((line) => line.includes(temporary))
  }
  return { code, stderr, stdout, left, before }
})

export const test = (name: string, body: string, imports = "") => `import { expect, it } from "vitest"\n${imports}it("${name}", () => {\n${body}\n})\n`

/** A weak function, a strong one and one no test calls, each with a test of its own (the last in the same file). */
export const CHANGES = {
  "src/strong.ts": "export const add = (a: number, b: number) => a + b\n\nexport const unused = (a: number) => a * 2\n",
  "src/strong.test.ts": test("adds", "  expect(add(2, 3)).toBe(5)", "import { add } from \"./strong.ts\"\n"),
  "src/weak.ts": "export const big = (n: number) => n > 10\n",
  "src/weak.test.ts": test("is a boolean", "  expect(typeof big(1)).toBe(\"boolean\")", "import { big } from \"./weak.ts\"\n")
}

export const decodeReport = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({
  engine: Schema.Struct({ name: Schema.String, version: Schema.NullOr(Schema.String) }),
  summary: Schema.Record(Schema.String, Schema.Int),
  mutants: Schema.Array(Schema.Struct({
    file: Schema.String,
    line: Schema.Int,
    operator: Schema.String,
    edit: Schema.String,
    status: Schema.String,
    statusReason: Schema.NullOr(Schema.String),
    killedBy: Schema.optionalKey(Schema.String)
  })),
  newTests: Schema.Array(Schema.Struct({
    id: Schema.String,
    file: Schema.String,
    runs: Schema.Int,
    failures: Schema.Int,
    incomplete: Schema.Int,
    namedAsKiller: Schema.Boolean
  })),
  warnings: Schema.Array(Schema.String)
})))

/** The test files' names, in a short form: where the run left the clone. */
export const NO_PROCESS = { files: [], processes: [] }

/** A test of strong.ts's add that does more first, with these imports. */
export const doing = (name: string, body: string, imports: ReadonlyArray<string>) =>
  test(name, `${body}\n  expect(add(2, 3)).toBe(5)`, [...imports, "import { add } from \"./strong.ts\"", ""].join("\n"))
