import { join } from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { Duration, Effect, FileSystem, Schedule } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { commitAll, git, read, realLayer } from "../../test/support/index.ts"
import { Files } from "../platform/index.ts"
import { changed, children } from "./index.ts"
import { CHANGES, decodeReport, exec, folder, hasUserSystemd, MAIN, mutantsOn, NO_PROCESS, project, test, writeAll } from "./testing/project.ts"

/** mutants over real tools: the built command on a small project of its own, with git, pnpm, systemd, fallow and vitest. */


/**
 * Whether a user systemd answers here, asked once when the file loads, so a case that needs one skips with
 * it.effect.skipIf, which the run's log names, rather than pass having run nothing (review v4-3 f).
 */
const userSystemd = await Effect.runPromise(hasUserSystemd.pipe(Effect.provide(realLayer)))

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
  // Without a user systemd, a child in a session of its own outlives the run: the documented limit.
  it.effect.skipIf(!userSystemd)("R2-Fix 15: a test that starts setsid sleep leaves no such process after the run (skipped without a user systemd)", () =>
    Effect.gen(function*() {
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
      if (userSystemd) {
        const processes = yield* exec("ps", ["-A", "-o", "args="], root)
        expect(processes.stdout.split("\n").filter((line) => line.includes(temporary))).toEqual([])
      }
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
        "src/added.ts": "export const added = true\nexport const other = false\n",
        "src/testing/helper.ts": "export const helper = true\n",
        "src/added.test.ts": "export const test = true\n"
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
        "src/added.ts": [[1, 2]],
        "src/testing/helper.ts": [[1, 1]],
        "src/added.test.ts": [[1, 1]]
      })
      // fallow's --diff-file (review v4-5): with the a/ and b/ prefixes, though diff.noprefix is set, and no test's or test helper's lines.
      const headers = found.patch.split("\n").filter((line) => line.startsWith("+++ "))
      expect(headers.toSorted()).toEqual([String.raw`+++ "b/src/\303\274.ts"`, "+++ b/src/[id].ts", "+++ b/src/added.ts", "+++ b/src/cut.ts", "+++ b/src/i.ts", "+++ b/src/new name.ts\t"])
      expect(found.patch).toContain("+const five = 5\n")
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
