import { existsSync, realpathSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { Duration, Effect, FileSystem, Schedule, Schema } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { parse, stringify } from "yaml"
import { commitAll, git, packageDir, read, realLayer, write } from "../../test/support/index.ts"
import { Files, Process } from "../platform/index.ts"
import { changed, children } from "./index.ts"

/** mutants over real tools: the built command on a small project of its own, with git, pnpm, systemd, fallow and vitest. */

const MAIN = join(packageDir, "dist/mutants/main.js")

const exec = Effect.fnUntraced(function*(cmd: string, args: ReadonlyArray<string>, cwd: string) {
  return yield* (yield* Process).run(cmd, args, cwd)
})

const folder = Effect.flatMap(Files, (files) => Effect.flatMap(files.tempDirectory, files.realPath))

const writeAll = (root: string, files: Readonly<Record<string, string>>) =>
  Effect.forEach(Object.entries(files), ([file, text]) => write(root, file, text), { discard: true })

/** Whether a user systemd answers here: the cases about processes in a session of their own need one. */
const hasUserSystemd = Effect.map(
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
const project = Effect.gen(function*() {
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
const mutantsOn = Effect.fnUntraced(function*(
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

const test = (name: string, body: string, imports = "") => `import { expect, it } from "vitest"\n${imports}it("${name}", () => {\n${body}\n})\n`

/** A weak function, a strong one and one no test calls, each with a test of its own (the last in the same file). */
const CHANGES = {
  "src/strong.ts": "export const add = (a: number, b: number) => a + b\n\nexport const unused = (a: number) => a * 2\n",
  "src/strong.test.ts": test("adds", "  expect(add(2, 3)).toBe(5)", "import { add } from \"./strong.ts\"\n"),
  "src/weak.ts": "export const big = (n: number) => n > 10\n",
  "src/weak.test.ts": test("is a boolean", "  expect(typeof big(1)).toBe(\"boolean\")", "import { big } from \"./weak.ts\"\n")
}

const decodeReport = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({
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
const NO_PROCESS = { files: [], processes: [] }

describe("mutants on a project", () => {
  it.effect("a weak function's mutants survive, a strong one's are killed, an uncalled one's have no coverage; nothing is left behind", () =>
    Effect.gen(function*() {
      const root = yield* project
      yield* writeAll(root, CHANGES)
      yield* commitAll(root, "change")
      const { before, code, left, stderr, stdout } = yield* mutantsOn(root, ["--max", "0"])
      expect([code, stderr]).toEqual([0, ""])
      const { engine, mutants, newTests, warnings } = decodeReport(stdout)
      expect(engine).toEqual({ name: "fallow", version: "3.52.0" })
      const byFile = (file: string) => mutants.filter((mutant) => mutant.file === file).map(({ line, status, statusReason }) => [line, status, statusReason])
      expect(byFile("src/strong.ts")).toEqual([
        [1, "killed", null],
        [1, "killed", null],
        [3, "noCoverage", "no test runs this line"],
        [3, "noCoverage", "no test runs this line"]
      ])
      expect(byFile("src/weak.ts").filter(([, status]) => status === "survived").length).toBeGreaterThan(0)
      expect(mutants.find(({ file, status }) => file === "src/strong.ts" && status === "killed")?.killedBy).toBe("src/strong.test.ts::adds")
      const steady = { runs: 10, failures: 0, incomplete: 0, namedAsKiller: true }
      expect(newTests).toEqual([
        { id: "src/strong.test.ts::adds", file: "src/strong.test.ts", ...steady },
        { id: "src/weak.test.ts::is a boolean", file: "src/weak.test.ts", ...steady }
      ])
      expect(warnings).toEqual([])
      expect(left).toEqual({ git: before, ...NO_PROCESS })
      expect(yield* (yield* Files).exists(join(root, "hook-ran"))).toBe(false)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("R2-Fix 1: a test that tags the clone → a warning that names the tag, and the project has no tag", () =>
    Effect.gen(function*() {
      const root = yield* project
      // The tag is there from the test's first run on (the related run's), so later runs leave it as it is.
      const tagging = test("tags", "  try {\n    execFileSync(\"git\", [\"tag\", \"v1\"], { stdio: \"ignore\" })\n  } catch {}\n  expect(add(2, 3)).toBe(5)", [
        "import { execFileSync } from \"node:child_process\"",
        "import { add } from \"./strong.ts\"",
        ""
      ].join("\n"))
      yield* writeAll(root, { "src/strong.ts": CHANGES["src/strong.ts"], "src/strong.test.ts": tagging })
      yield* commitAll(root, "change")
      const { before, code, left, stderr, stdout } = yield* mutantsOn(root)
      expect([code, stderr]).toEqual([0, ""])
      expect(decodeReport(stdout).warnings).toContainEqual(
        "the tests changed git state in the scratch clone (ref refs/tags/v1 added): kills after it may be false"
      )
      expect(left).toEqual({ git: before, ...NO_PROCESS })
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("R2-Fix 6: --vitest-project nosuch → exit 2, one line on stderr that names it, nothing on stdout or left behind", () =>
    Effect.gen(function*() {
      const root = yield* project
      yield* writeAll(root, CHANGES)
      yield* commitAll(root, "change")
      const { before, code, left, stderr, stdout } = yield* mutantsOn(root, ["--vitest-project", "nosuch"])
      expect([code, stdout]).toEqual([2, ""])
      expect(stderr).toMatch(/^mutants: fallow mutation exited 2: .*nosuch.*\n$/u)
      expect(stderr.trimEnd().split("\n")).toHaveLength(1)
      expect(left).toEqual({ git: before, ...NO_PROCESS })
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("a lockfile that doesn't match package.json → exit 2 with pnpm's reason and the advice, and nothing left behind", () =>
    Effect.gen(function*() {
      const root = yield* project
      const manifest = yield* read(join(root, "package.json"))
      yield* writeAll(root, { ...CHANGES, "package.json": manifest.replace("\"vitest\"", "\"not-locked\":\"1.0.0\",\"vitest\"") })
      yield* commitAll(root, "change")
      const { before, code, left, stderr, stdout } = yield* mutantsOn(root)
      expect([code, stdout]).toEqual([2, ""])
      expect(stderr).toMatch(/^mutants: pnpm install failed in the scratch clone of \w{7}: ERR_PNPM_OUTDATED_LOCKFILE .+; update and commit pnpm-lock\.yaml\n$/u)
      expect(left).toEqual({ git: before, ...NO_PROCESS })
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})

describe("mutants on a project: what its tests start", () => {
  it.effect("R2-Fix 15: a test that starts setsid sleep leaves no such process after the run (with a user systemd)", () =>
    Effect.gen(function*() {
      if (!(yield* hasUserSystemd)) {
        // Without a user systemd, a child in a session of its own outlives the run: the documented limit.
        return
      }
      const root = yield* project
      const sleeping = test("starts a sleeper", "  spawn(\"setsid\", [\"sleep\", \"3171\"], { detached: true, stdio: \"ignore\" }).unref()\n  expect(add(2, 3)).toBe(5)", [
        "import { spawn } from \"node:child_process\"",
        "import { add } from \"./strong.ts\"",
        ""
      ].join("\n"))
      yield* writeAll(root, { "src/strong.ts": CHANGES["src/strong.ts"], "src/strong.test.ts": sleeping })
      yield* commitAll(root, "change")
      const { code, stderr } = yield* mutantsOn(root)
      expect([code, stderr]).toEqual([0, ""])
      const processes = yield* exec("ps", ["-A", "-o", "args="], root)
      expect(processes.stdout.split("\n").filter((line) => line.trim() === "sleep 3171")).toEqual([])
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.live("R2-Fix 8: SIGHUP mid-run → exit 129, no standard-check-* folder and no child left", () =>
    Effect.gen(function*() {
      const root = yield* project
      yield* writeAll(root, CHANGES)
      yield* commitAll(root, "change")
      const temporary = yield* folder
      const fs = yield* FileSystem.FileSystem
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(
        ChildProcess.make("node", [MAIN, "--base", "HEAD~1"], { cwd: root, env: { TMPDIR: temporary }, extendEnv: true })
      )
      // Mid-run: once a scratch clone is there.
      yield* Effect.gen(function*() {
        const names = yield* fs.readDirectory(temporary)
        const inside = yield* Effect.forEach(names.filter((name) => name.startsWith("standard-check-")), (name) =>
          Effect.orElseSucceed(fs.readDirectory(join(temporary, name)), () => []))
        return inside.flat().includes("standard-mutants-head") ? yield* Effect.void : yield* Effect.fail("not yet")
      }).pipe(Effect.retry(Schedule.spaced("100 millis")), Effect.timeout("2 minutes"))
      yield* handle.kill({ killSignal: "SIGHUP" })
      const code = Number(yield* handle.exitCode)
      expect(code).toBe(129)
      const left = (yield* fs.readDirectory(temporary)).filter((name) => name !== "node-compile-cache")
      expect(left).toEqual([])
      if (yield* hasUserSystemd) {
        const processes = yield* exec("ps", ["-A", "-o", "args="], root)
        expect(processes.stdout.split("\n").filter((line) => line.includes(temporary))).toEqual([])
      }
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})

/** A test of strong.ts's add that does more first, with these imports. */
const doing = (name: string, body: string, imports: ReadonlyArray<string>) =>
  test(name, `${body}\n  expect(add(2, 3)).toBe(5)`, [...imports, "import { add } from \"./strong.ts\"", ""].join("\n"))

describe("mutants on a project: what its tests can reach (review v4-1)", () => {
  it.effect("Fix 2: a test's systemd-run --user fails, and its setsid child is still ended by the scope's kill", () =>
    Effect.gen(function*() {
      if (!(yield* hasUserSystemd)) {
        // Without a user systemd there is no service manager to ask.
        return
      }
      const root = yield* project
      const probe = join(yield* folder, "probe")
      const asking = doing("asks systemd", [
        "  const asked = spawnSync(\"systemd-run\", [\"--user\", \"--quiet\", \"--collect\", \"sleep\", \"3173\"], { stdio: \"ignore\" })",
        "  appendFileSync(process.env.MUTANTS_PROBE, `${asked.status}\\n`)",
        "  spawn(\"setsid\", [\"sleep\", \"3174\"], { detached: true, stdio: \"ignore\" }).unref()"
      ].join("\n"), ["import { spawn, spawnSync } from \"node:child_process\"", "import { appendFileSync } from \"node:fs\""])
      yield* writeAll(root, { "src/strong.ts": CHANGES["src/strong.ts"], "src/strong.test.ts": asking })
      yield* commitAll(root, "change")
      const sleeping = Effect.map(exec("ps", ["-A", "-o", "args="], root), ({ stdout }) =>
        stdout.split("\n").filter((line) => /^(?:\/usr\/bin\/)?sleep 317[34]$/u.test(line.trim())))
      const { code, stderr } = yield* mutantsOn(root, ["--max", "2"], { env: [`MUTANTS_PROBE=${probe}`] })
      const left = yield* sleeping
      expect([code, stderr]).toEqual([0, ""])
      const statuses = (yield* read(probe)).trim().split("\n")
      expect(statuses.length).toBeGreaterThan(0)
      expect(statuses.filter((status) => status === "0")).toEqual([])
      expect(left).toEqual([])
    }).pipe(
      // A sleeper that got out is ended here, so a failure leaves none behind.
      Effect.ensuring(Effect.ignore(exec("pkill", ["-f", "^(/usr/bin/)?sleep 317[34]$"], "/"))),
      Effect.scoped,
      Effect.provide(realLayer)
    ))

  it.effect("Fix 3: a test that hides a file it leaves through .git/info/exclude → a git-state warning that names the file", () =>
    Effect.gen(function*() {
      const root = yield* project
      const hiding = doing("hides a file", [
        "  writeFileSync(\"leftover.txt\", \"x\")",
        String.raw`  appendFileSync(".git/info/exclude", "leftover.txt\n")`
      ].join("\n"), ["import { appendFileSync, mkdirSync, writeFileSync } from \"node:fs\"", "mkdirSync(\".git/info\", { recursive: true })"])
      yield* writeAll(root, { "src/strong.ts": CHANGES["src/strong.ts"], "src/strong.test.ts": hiding })
      yield* commitAll(root, "change")
      const { before, code, left, stderr, stdout } = yield* mutantsOn(root, ["--max", "2"])
      expect([code, stderr]).toEqual([0, ""])
      expect(decodeReport(stdout).warnings).toContainEqual(
        "the tests changed git state in the scratch clone (file .git/info/exclude added): kills after it may be false"
      )
      expect(left).toEqual({ git: before, ...NO_PROCESS })
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("Fix 4: on the store's disk, the clone's packages are copies, not links to the store's files", () =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      // This repository's vitest is linked to the store when they share a disk; a folder there shows what an install links.
      const ours = statSync(realpathSync(join(packageDir, "../../node_modules/vitest/package.json")))
      const cache = join(homedir(), ".cache")
      if (ours.nlink <= 1 || !existsSync(cache) || statSync(cache).dev !== ours.dev) {
        // No folder of the user's on the store's disk, or this repository's install copied: no link to look for.
        return
      }
      const temporary = yield* fs.makeTempDirectoryScoped({ directory: cache, prefix: "standard-mutants-test-" })
      const root = yield* project
      const probe = join(yield* folder, "probe")
      const looking = doing("looks at vitest", [
        "  const { dev, ino } = statSync(realpathSync(\"node_modules/vitest/package.json\"))",
        "  appendFileSync(process.env.MUTANTS_PROBE, `${dev} ${ino}\\n`)"
      ].join("\n"), ["import { appendFileSync, realpathSync, statSync } from \"node:fs\""])
      yield* writeAll(root, { "src/strong.ts": CHANGES["src/strong.ts"], "src/strong.test.ts": looking })
      yield* commitAll(root, "change")
      const { code, stderr } = yield* mutantsOn(root, ["--max", "2"], { env: [`MUTANTS_PROBE=${probe}`], temporary })
      expect([code, stderr]).toEqual([0, ""])
      const seen = [...new Set((yield* read(probe)).trim().split("\n"))]
      expect(seen.length).toBeGreaterThan(0)
      expect(seen.map((line) => line.split(" ")[0])).toEqual(seen.map(() => String(ours.dev)))
      expect(seen).not.toContain(`${ours.dev} ${ours.ino}`)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})

describe("changed on a real repository", () => {
  const LINES = "const one = 1\nconst two = 2\nconst three = 3\nconst four = 4\n"

  it.effect("gives each file's new lines since the merge-base, whatever its name is and git is set to", () =>
    Effect.gen(function*() {
      const root = yield* folder
      const fs = yield* FileSystem.FileSystem
      yield* git(root, ["init", "--quiet", "--initial-branch=main"])
      const before = ["old name", "[id]", "i", "ü", "gone", "cut"].map((name) => [`src/${name}.ts`, `// ${name}\n${LINES}`])
      yield* writeAll(root, Object.fromEntries(before))
      yield* commitAll(root, "base")
      const base = (yield* git(root, ["rev-parse", "HEAD"])).trim()
      yield* git(root, ["switch", "--quiet", "-c", "work"])
      yield* git(root, ["mv", "src/old name.ts", "src/new name.ts"])
      yield* git(root, ["rm", "--quiet", "src/gone.ts"])
      yield* writeAll(root, {
        "src/new name.ts": `// old name\n${LINES.replace("= 2", "= 22")}const five = 5\n`,
        "src/[id].ts": `// changed\n${LINES}`,
        "src/i.ts": `// i\n${LINES.replace("= 4", "= 44")}`,
        "src/ü.ts": `// ü\n\n\n${LINES}`,
        "src/cut.ts": `// cut\n${LINES.replace("const two = 2\n", "")}`,
        "src/added.ts": "export const added = true\nexport const other = false\n"
      })
      yield* fs.symlink("added.ts", join(root, "src/link.ts"))
      yield* commitAll(root, "change")
      const head = (yield* git(root, ["rev-parse", "HEAD"])).trim()
      yield* git(root, ["switch", "--quiet", "main"])
      yield* writeAll(root, { "src/later.ts": LINES })
      yield* commitAll(root, "later, on main")
      yield* git(root, ["switch", "--quiet", "work"])
      const settings = { "diff.renames": "false", "diff.noprefix": "true", "diff.external": "false", "diff.interHunkContext": "9", "color.ui": "always" }
      yield* Effect.forEach(Object.entries(settings), (setting) => git(root, ["config", ...setting]), { discard: true })
      yield* writeAll(root, { "src/i.ts": "", "src/untracked.ts": "", "src/staged.ts": "" })
      yield* git(root, ["add", "src/staged.ts"])

      const found = yield* changed(root, "main", head)
      expect(found.base).toBe(base)
      expect(Object.fromEntries(found.files.map(({ path, ranges }) => [path, ranges]))).toEqual({
        "src/new name.ts": [[3, 3], [6, 6]],
        "src/[id].ts": [[1, 1]],
        "src/i.ts": [[5, 5]],
        "src/ü.ts": [[2, 3]],
        "src/cut.ts": [],
        "src/added.ts": [[1, 2]]
      })
      expect(found.uncommitted).toEqual(["src/i.ts", "src/staged.ts", "src/untracked.ts"])
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})

describe("mutants' commands", () => {
  it.live("Fix 6: one whose parent exits at once returns soon, though a process it left (sleep 8 &) holds its output open", () =>
    Effect.gen(function*() {
      const kids = yield* children
      const [took, result] = yield* Effect.timed(kids.run("sh", ["-c", "sleep 8 & echo $!; echo parent-exits >&2"], "/"))
      const [pid = ""] = result.stdout.split("\n")
      // With a user systemd the scope's kill has ended it already; without one it is ended here.
      yield* Effect.ignore(exec("kill", [pid], "/"))
      expect([result.code, result.stderr]).toEqual([0, "parent-exits\n"])
      expect(Duration.toMillis(took)).toBeLessThan(4000)
    }).pipe(Effect.provide(realLayer)))
})
