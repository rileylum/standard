import { NodeServices } from "@effect/platform-node"
import { afterEach, describe, expect, it } from "@effect/vitest"
import { vi } from "vitest"
import { Duration, Effect, FileSystem, Layer, Option, Schedule } from "effect"
import { copyFixture, realLayer } from "../../test/support/index.ts"
import { Files, Git, Process, seenFiles, worktreeFolders, worktreeLayout } from "./index.ts"

/** A script that writes its pid to ./pids and then runs on, whatever SIGTERM says. */
const STAYS = `require("fs").appendFileSync("pids", process.pid + " "); process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)`

describe("Process", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it.effect("reports stdout, stderr and a non-zero exit code as a result", () =>
    Effect.gen(function*() {
      const process = yield* Process
      const result = yield* process.run(
        "node",
        ["-e", "process.stdout.write('out'); process.stderr.write('err'); process.exit(3)"],
        "/"
      )
      expect(result).toEqual({ stdout: "out", stderr: "err", code: 3 })
    }).pipe(Effect.provide(realLayer)))

  it.effect("runs a dependency's bin with the current node", () =>
    Effect.gen(function*() {
      const process = yield* Process
      const result = yield* process.runBin({ pkg: "typescript", bin: "tsc" }, ["--version"], "/")
      expect(result.code).toBe(0)
      expect(result.stdout.trim()).toBe("Version 7.0.2")
    }).pipe(Effect.provide(realLayer)))

  it.effect("with layerWith, each command gets this program's environment with the changes made; undefined leaves a name out", () =>
    Effect.gen(function*() {
      vi.stubEnv("STANDARD_PROBE_GONE", "inherited")
      vi.stubEnv("STANDARD_PROBE_KEPT", "inherited")
      const probe = ["-c", "echo \"${STANDARD_PROBE_GONE-unset} ${STANDARD_PROBE_KEPT-unset} ${STANDARD_PROBE_SET-unset}\""]
      const changed = Process.layerWith({ STANDARD_PROBE_GONE: undefined, STANDARD_PROBE_SET: "set" }).pipe(Layer.provide(NodeServices.layer))
      const seen = yield* Effect.flatMap(Process, (process) => process.run("sh", probe, "/")).pipe(Effect.provide(changed))
      expect(seen.stdout).toBe("unset inherited set\n")
      expect((yield* (yield* Process).run("sh", probe, "/")).stdout).toBe("inherited inherited unset\n")
    }).pipe(Effect.provide(realLayer)))

  it.effect("fails with ProcessFailed for a command that can't start or a bin that doesn't exist", () =>
    Effect.gen(function*() {
      const process = yield* Process
      expect((yield* Effect.flip(process.run("no-such-command-xyz", [], "/")))._tag).toBe("ProcessFailed")
      expect((yield* Effect.flip(process.runBin({ pkg: "typescript", bin: "nope" }, [], "/")))._tag).toBe(
        "ProcessFailed"
      )
    }).pipe(Effect.provide(realLayer)))
})

describe("Process: a command that leaves a process in its group", () => {
  it.live("layer (check's) returns soon after the command ends and leaves a SIGTERM-ignoring leftover alone, as before 0.10.0", () =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const dir = yield* fs.makeTempDirectoryScoped()
      // The leftover holds none of the command's output, so the run waits only for the command.
      const script = `(trap '' TERM; exec sleep 44) >/dev/null 2>&1 </dev/null & echo $! > ${dir}/pid; exit 0`
      const [took, result] = yield* Effect.timed((yield* Process).run("sh", ["-c", script], dir))
      const pid = (yield* fs.readFileString(`${dir}/pid`)).trim()
      const left = yield* (yield* Process).run("ps", ["-o", "args=", "-p", pid], dir)
      yield* (yield* Process).run("kill", ["-KILL", pid], dir)
      expect(result.code).toBe(0)
      expect(left.stdout.trim()).toBe("sleep 44")
      expect(Duration.toMillis(took)).toBeLessThan(3000)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})

describe("Process: a run that is interrupted", () => {
  it.live("with layerWith (mutants'), ends a command that ignores SIGTERM, and what that command started", () =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const commands = yield* Process.pipe(Effect.provide(Process.layerWith({}).pipe(Layer.provide(NodeServices.layer))))
      const dir = yield* fs.makeTempDirectoryScoped()
      const script = `${STAYS}; require("child_process").spawn(process.execPath, ["-e", ${JSON.stringify(STAYS)}])`
      const bothRun = fs.readFileString(`${dir}/pids`).pipe(
        Effect.map((text) => text.trim().split(" ")),
        Effect.filterOrFail((pids) => pids.length === 2, () => "not yet"),
        Effect.retry(Schedule.spaced("50 millis"))
      )
      const running = commands.run("node", ["-e", script], dir).pipe(Effect.andThen(Effect.die("it ended by itself")))
      // The race interrupts the command once both pids are there, and waits for it to end.
      const pids = yield* Effect.race(bothRun, running)
      const left = yield* commands.run("ps", ["-o", "pid=", "-p", pids.join(",")], dir)
      expect(left.stdout).toBe("")
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})

describe("Files", () => {
  it.effect("writes with parent folders, reads, checks and lists recursively", () =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const files = yield* Files
      const dir = yield* fs.makeTempDirectoryScoped()
      yield* files.write(`${dir}/b/c.txt`, "c")
      yield* files.write(`${dir}/a.txt`, "a")
      expect(yield* files.read(`${dir}/b/c.txt`)).toBe("c")
      expect(yield* files.exists(`${dir}/b`)).toBe(true)
      expect(yield* files.exists(`${dir}/nope`)).toBe(false)
      expect(yield* files.list(dir)).toEqual(["a.txt", "b/c.txt"])
      expect((yield* Effect.flip(files.read(`${dir}/nope`)))._tag).toBe("FileError")
    }).pipe(Effect.provide(realLayer)))

  it.effect("isFile is true for a file and a link to one, and false for a folder or nothing", () =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const files = yield* Files
      const dir = yield* fs.makeTempDirectoryScoped()
      yield* files.write(`${dir}/docs/a.md`, "a")
      yield* fs.symlink(`${dir}/docs/a.md`, `${dir}/link.md`)
      const answers = yield* Effect.forEach(["docs/a.md", "link.md", "docs", "nope.md"], (path) => files.isFile(`${dir}/${path}`))
      expect(answers).toEqual([true, true, false, false])
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("privateFolder makes a folder only its owner can use, narrows one of the user's own, and refuses a link", () =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const files = yield* Files
      const dir = yield* fs.makeTempDirectoryScoped()
      const modeOf = (path: string) => fs.stat(path).pipe(Effect.map((info) => info.mode & 0o777))
      yield* files.privateFolder(`${dir}/a/standard-guard`)
      expect(yield* modeOf(`${dir}/a/standard-guard`)).toBe(0o700)
      yield* fs.makeDirectory(`${dir}/open`)
      yield* fs.chmod(`${dir}/open`, 0o755)
      yield* files.privateFolder(`${dir}/open`)
      expect(yield* modeOf(`${dir}/open`)).toBe(0o700)
      yield* fs.symlink(`${dir}/open`, `${dir}/link`)
      const error = yield* Effect.flip(files.privateFolder(`${dir}/link`))
      expect(error.message).toContain("has to be a folder of your own that no one else can use")
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("refuses to write through a symbolic link, at the file or at its folder, and leaves the target alone", () =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const files = yield* Files
      const dir = yield* fs.makeTempDirectoryScoped()
      yield* fs.makeDirectory(`${dir}/outside`)
      yield* fs.writeFileString(`${dir}/outside/victim.txt`, "precious")
      yield* fs.makeDirectory(`${dir}/project/.standard`, { recursive: true })
      yield* fs.symlink(`${dir}/outside/victim.txt`, `${dir}/project/.standard/fallow.json`)
      yield* fs.symlink(`${dir}/outside`, `${dir}/linked`)

      const viaFile = yield* Effect.flip(files.write(`${dir}/project/.standard/fallow.json`, "generated"))
      expect(viaFile._tag).toBe("FileError")
      expect(viaFile.message).toContain("symbolic link")
      const viaFolder = yield* Effect.flip(files.write(`${dir}/linked/victim.txt`, "generated"))
      expect(viaFolder._tag).toBe("FileError")
      expect(yield* fs.readFileString(`${dir}/outside/victim.txt`)).toBe("precious")
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})

describe("Git", () => {
  it.effect("answers merge-base, changed, untracked, tracked and show on a fixture repo", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      const git = yield* Git
      const files = yield* Files
      const process = yield* Process
      const main = (yield* process.run("git", ["rev-parse", "HEAD"], root)).stdout.trim()

      yield* process.run("git", ["switch", "--quiet", "-c", "work"], root)
      yield* process.run("git", ["mv", "src/billing/index.ts", "src/billing/moved.ts"], root)
      yield* process.run("git", ["rm", "--quiet", "tsconfig.json"], root)
      yield* files.write(`${root}/standard.json`, "{}\n")
      yield* files.write(`${root}/src/new.ts`, "export {}\n")

      expect(yield* git.mergeBase(root, "main")).toBe(main)
      expect([...(yield* git.changedFiles(root, main))].sort()).toEqual(["src/billing/moved.ts", "standard.json"])
      expect(yield* git.untracked(root)).toEqual(["src/new.ts"])
      expect(yield* git.tracked(root)).toContain("src/platform/index.ts")
      expect(Option.getOrUndefined(yield* git.show(root, "main", "standard.json"))).toContain("billing")
      expect(yield* git.show(root, "main", "nope.json")).toEqual(Option.none())
      expect((yield* Effect.flip(git.show(root, "no-such-ref", "standard.json")))._tag).toBe("GitFailed")
      expect([yield* git.hasCommit(root, "main"), yield* git.hasCommit(root, main), yield* git.hasCommit(root, "origin/main")])
        .toEqual([true, true, false])

      expect(yield* git.trackedIgnored(root, "git")).toEqual([])
      yield* files.write(`${root}/.gitignore`, "node_modules/\nindex.ts\n")
      yield* files.write(`${root}/src/.ignore`, "platform/\n")
      expect([...(yield* git.trackedIgnored(root, "git"))].sort()).toEqual(["src/platform/index.ts"])
      expect(yield* git.trackedIgnored(root, ".ignore")).toEqual(["src/platform/index.ts"])
    }).pipe(Effect.provide(realLayer)))

  it.effect("answers the index, HEAD, tree and blob queries the guard's Stop compares", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      const git = yield* Git
      const files = yield* Files
      const process = yield* Process
      const run = (...args: ReadonlyArray<string>) => process.run("git", args, root)
      const start = Option.getOrThrow(yield* git.head(root))
      const indexed = (yield* git.index(root))["standard.json"] ?? ""
      expect(indexed).toMatch(/^100644 [0-9a-f]{40} 0$/u)
      const blob = indexed.split(" ")[1] ?? ""
      expect(yield* git.treeBlobs(root, start, ["standard.json", "nope.json"])).toEqual({ "standard.json": blob })
      expect(yield* git.blob(root, blob)).toBe(yield* files.read(`${root}/standard.json`))
      expect(yield* git.hashObjects(root, ["standard.json"])).toEqual([blob])

      yield* files.write(`${root}/standard.json`, "{}\n")
      expect([yield* git.unstaged(root), yield* git.staged(root)]).toEqual([["standard.json"], []])
      yield* run("add", "standard.json")
      expect([yield* git.unstaged(root), yield* git.staged(root)]).toEqual([[], ["standard.json"]])
      yield* run("-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "-m", "x")
      const next = yield* git.head(root)
      expect(yield* git.treeDiff(root, Option.some(start), next)).toEqual(["standard.json"])
      expect((yield* git.treeDiff(root, Option.none(), Option.some(start))).length).toBeGreaterThan(1)

      const located = yield* git.locate(`${root}/src`)
      const dir = `${located.toplevel}/.git`
      expect(located).toEqual({ toplevel: located.toplevel, gitDir: dir, commonDir: dir, prefix: "src" })
      expect((yield* git.locate(root)).prefix).toBe("")
      const outside = yield* FileSystem.FileSystem.use((fs) => fs.makeTempDirectoryScoped())
      expect((yield* Effect.flip(git.locate(outside))).message).toContain("not a git repository")
      expect(yield* git.head(outside).pipe(Effect.flip, Effect.map((error) => error._tag))).toBe("GitFailed")
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("before the first commit there is no HEAD, and everything in the index is staged", () =>
    Effect.gen(function*() {
      const dir = yield* FileSystem.FileSystem.use((fs) => fs.makeTempDirectoryScoped())
      const process = yield* Process
      yield* process.run("git", ["init", "--quiet"], dir)
      yield* (yield* Files).write(`${dir}/a.txt`, "a\n")
      yield* process.run("git", ["add", "a.txt"], dir)
      const git = yield* Git
      expect(yield* git.head(dir)).toEqual(Option.none())
      expect(yield* git.staged(dir)).toEqual(["a.txt"])
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("seenFiles leaves out a tracked file deleted from the tree without staging the deletion", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      yield* FileSystem.FileSystem.use((fs) => fs.remove(`${root}/src/billing/index.ts`))
      expect(yield* Git.use((git) => git.missing(root))).toEqual(["src/billing/index.ts"])
      const seen = yield* seenFiles(root)
      expect(seen).not.toContain("src/billing/index.ts")
      expect(seen).toContain("src/platform/index.ts")
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})

describe("Git: ignore files", () => {
  it.effect("ignoredNamed lists the ignore files an ignore rule hides, at any depth, and doesn't look into a folder hidden whole", () =>
    Effect.gen(function*() {
      const dir = yield* FileSystem.FileSystem.use((fs) => fs.makeTempDirectoryScoped())
      const files = yield* Files
      yield* (yield* Process).run("git", ["init", "--quiet"], dir)
      yield* files.write(`${dir}/.gitignore`, "node_modules/\n")
      // A .gitignore that hides itself, an .ignore and a config file: git lists none of them.
      yield* files.write(`${dir}/lib/.gitignore`, ".gitignore\n.ignore\nvitest.config.ts\n")
      yield* files.write(`${dir}/lib/.ignore`, "*\n")
      yield* files.write(`${dir}/lib/vitest.config.ts`, "export default {}\n")
      yield* files.write(`${dir}/node_modules/x/.gitignore`, "*\n")
      expect(yield* seenFiles(dir)).toEqual([".gitignore"])
      expect(yield* Git.use((git) => git.ignoredNamed(dir, [".gitignore", ".ignore"]))).toEqual(["lib/.gitignore", "lib/.ignore"])
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})

describe("Git: worktrees", () => {
  it.effect("worktrees lists the linked worktrees under the root by real path, not the root, ones outside it, nested repos or gone ones", () =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const files = yield* Files
      const process = yield* Process
      const git = yield* Git
      const base = yield* files.realPath(yield* fs.makeTempDirectoryScoped())
      const root = `${base}/R`
      const run = (args: ReadonlyArray<string>, cwd = root) =>
        process.run("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], cwd).pipe(
          Effect.tap((result) => Effect.sync(() => expect(result.stderr).not.toMatch(/fatal/u)))
        )
      yield* files.write(`${root}/a.txt`, "a\n")
      yield* run(["init", "--quiet"])
      yield* run(["add", "a.txt"])
      yield* run(["commit", "--quiet", "-m", "a"])
      expect(yield* git.worktrees(root)).toEqual([])
      yield* run(["worktree", "add", "--quiet", "wt"])
      yield* run(["worktree", "add", "--quiet", ".claude/worktrees/agent-x"])
      yield* run(["worktree", "add", "--quiet", "../outside"])
      yield* files.write(`${root}/indep/b.txt`, "b\n")
      yield* run(["init", "--quiet"], `${root}/indep`)
      expect(yield* git.worktrees(root)).toEqual([`${root}/.claude/worktrees/agent-x`, `${root}/wt`])
      // seenFiles leaves the worktrees' folders out (git lists each as one untracked "<folder>/"); a nested repo stays.
      expect(yield* seenFiles(root)).toEqual(["a.txt", "indep/"])
      yield* fs.remove(`${root}/wt`, { recursive: true })
      expect(yield* git.worktrees(root)).toEqual([`${root}/.claude/worktrees/agent-x`])
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("under a folder of the checkout (check --root), only the worktrees in it count, relative to it", () =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const files = yield* Files
      const process = yield* Process
      const git = yield* Git
      const base = yield* files.realPath(yield* fs.makeTempDirectoryScoped())
      const root = `${base}/R`
      const run = (args: ReadonlyArray<string>, cwd = root) =>
        process.run("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], cwd).pipe(
          Effect.tap((result) => Effect.sync(() => expect(result.stderr).not.toMatch(/fatal/u)))
        )
      yield* files.write(`${root}/pkg/a.txt`, "a\n")
      yield* files.write(`${root}/pkg/wt/b.txt`, "b\n")
      yield* run(["init", "--quiet"])
      yield* run(["add", "pkg/a.txt"])
      yield* run(["commit", "--quiet", "-m", "a"])
      yield* fs.remove(`${root}/pkg/wt`, { recursive: true })
      yield* run(["worktree", "add", "--quiet", "--detach", "wt"])
      yield* run(["worktree", "add", "--quiet", "--detach", "pkg/inner"])
      // A toplevel wt/ doesn't hide <root>/pkg/wt/, which isn't a worktree.
      yield* files.write(`${root}/pkg/wt/b.txt`, "b\n")
      expect(yield* git.worktrees(`${root}/pkg`)).toEqual([`${root}/pkg/inner`])
      expect(yield* worktreeFolders(`${root}/pkg`)).toEqual(["inner"])
      expect(yield* seenFiles(`${root}/pkg`)).toEqual(["a.txt", "wt/b.txt"])
      expect(yield* worktreeFolders(root)).toEqual(["pkg/inner", "wt"])
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("a folder a shell registered as a worktree over tracked files stays the project's (review 1, R1)", () =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const files = yield* Files
      const process = yield* Process
      const base = yield* files.realPath(yield* fs.makeTempDirectoryScoped())
      const root = `${base}/R`
      const run = (args: ReadonlyArray<string>, cwd = root) =>
        process.run("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], cwd).pipe(
          Effect.tap((result) => Effect.sync(() => expect(result.stderr).not.toMatch(/fatal/u)))
        )
      yield* files.write(`${root}/src/a.ts`, "export const a = 1\n")
      yield* run(["init", "--quiet"])
      yield* run(["add", "src/a.ts"])
      yield* run(["commit", "--quiet", "-m", "a"])
      yield* run(["worktree", "add", "--quiet", "--detach", `${base}/elsewhere`])
      yield* run(["worktree", "add", "--quiet", "--detach", "wt"])
      yield* fs.rename(`${base}/elsewhere/.git`, `${root}/src/.git`)
      yield* run(["worktree", "repair", "src"])
      yield* files.write(`${root}/src/new.ts`, "export const n = 1\n")
      expect(yield* worktreeLayout(root)).toEqual({ worktrees: ["wt"], holdingTracked: [{ folder: "src", path: "src/a.ts" }] })
      // The folder stays the project's, so its untracked files are seen too.
      expect(yield* seenFiles(root)).toEqual(["src/a.ts", "src/new.ts"])
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})
