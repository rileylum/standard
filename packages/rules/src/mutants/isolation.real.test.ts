import { randomBytes } from "node:crypto"
import { existsSync, realpathSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { Effect, FileSystem } from "effect"
import { packageDir, realLayer } from "../../test/support/index.ts"
import { CHANGES, commitAll, decodeReport, doing, exec, folder, hasUserSystemd, mutantsOn, NO_PROCESS, project, read, writeAll } from "./testing/project.ts"

/** mutants over real tools: what a project's tests can reach and leave in the scratch clone, and how mutants exits. */

/** A test that asks systemd for a unit of its own (MUTANTS_UNIT), and starts a sleeper in a session of its own. */
const ASKING = doing("asks systemd", [
  "  const asked = spawnSync(\"systemd-run\", [\"--user\", \"--quiet\", \"--collect\", `--unit=${process.env.MUTANTS_UNIT}`, \"sleep\", \"3173\"], { stdio: \"ignore\" })",
  "  appendFileSync(process.env.MUTANTS_PROBE, `${asked.status}\\n`)",
  // detached: the sleeper is in a session of its own, as setsid makes one, and its pid is the one written.
  "  const sleeper = spawn(\"sleep\", [\"3174\"], { detached: true, stdio: \"ignore\" })",
  "  appendFileSync(process.env.MUTANTS_PIDS, `${sleeper.pid}\\n`)",
  "  sleeper.unref()"
].join("\n"), ["import { spawn, spawnSync } from \"node:child_process\"", "import { appendFileSync } from \"node:fs\""])

/** The pids the test wrote to the file. */
const startedIn = (pids: string) =>
  Effect.map(Effect.orElseSucceed(read(pids), () => ""), (text) => text.split("\n").filter((pid) => pid !== ""))

/** Each pid the test wrote that is still a sleep 3174: a pid that was reused since is someone else's. */
const sleepersIn = (pids: string) =>
  Effect.flatMap(startedIn(pids), (all) =>
    Effect.map(Effect.forEach(all, (pid) => exec("ps", ["-o", "args=", "-p", pid], "/")), (seen) =>
      all.filter((_, at) => /^(?:\/usr\/bin\/)?sleep 3174$/u.test(seen[at]?.stdout.trim() ?? ""))))

/** This repository's vitest is linked to the store when they share a disk; a folder there shows what an install links. */
const ours = statSync(realpathSync(join(packageDir, "../../node_modules/vitest/package.json")))
const cache = join(homedir(), ".cache")
/** Whether there is a link to look for: this repository's install linked, and a folder of the user's on the store's disk. */
const linkedStore = ours.nlink > 1 && existsSync(cache) && statSync(cache).dev === ours.dev


/**
 * Whether a user systemd answers here, asked once when the file loads, so a case that needs one skips with
 * it.effect.skipIf, which the run's log names, rather than pass having run nothing (review v4-3 f).
 */
const userSystemd = await Effect.runPromise(hasUserSystemd.pipe(Effect.provide(realLayer)))

describe("mutants on a project: what its tests can reach (review v4-1)", () => {
  // Without a user systemd there is no service manager to ask.
  it.effect.skipIf(!userSystemd)("Fix 2: a test's systemd-run --user fails, and its setsid child is still ended by the scope's kill (skipped without a user systemd)", () =>
    Effect.gen(function*() {
      const root = yield* project
      const probe = join(yield* folder, "probe")
      const pids = join(yield* folder, "pids")
      // The unit is this test's own, so its cleanup stops nothing another run started.
      const unit = `standard-mutants-test-${randomBytes(4).toString("hex")}`
      yield* writeAll(root, { "src/strong.ts": CHANGES["src/strong.ts"], "src/strong.test.ts": ASKING })
      yield* commitAll(root, "change")
      const started = startedIn(pids)
      const sleeping = sleepersIn(pids)
      const cleanup = Effect.gen(function*() {
        yield* Effect.forEach(yield* sleeping, (pid) => exec("kill", ["-KILL", pid], "/"))
        yield* exec("systemctl", ["--user", "stop", `${unit}.service`], "/")
      })
      yield* Effect.gen(function*() {
        const { code, stderr } = yield* mutantsOn(root, ["--max", "2"], { env: [`MUTANTS_PROBE=${probe}`, `MUTANTS_PIDS=${pids}`, `MUTANTS_UNIT=${unit}`] })
        const left = yield* sleeping
        expect([code, stderr]).toEqual([0, ""])
        const statuses = (yield* read(probe)).trim().split("\n")
        expect(statuses.length).toBeGreaterThan(0)
        expect(statuses.filter((status) => status === "0")).toEqual([])
        expect((yield* started).length).toBeGreaterThan(0)
        expect(left).toEqual([])
      }).pipe(
        // A sleeper or unit of this test's that got out is ended here, so a failure leaves none behind.
        Effect.ensuring(Effect.ignore(cleanup))
      )
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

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

  it.effect.skipIf(!linkedStore)(
    "Fix 4: on the store's disk, the clone's packages are copies, not links to the store's files (skipped when this repository's install is copied, or ~/.cache isn't on the store's disk)",
    () =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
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

describe("mutants on a project: what its tests leave (review v4-2)", () => {
  it.effect("Fix 2 and 3: a test that writes into node_modules, a hook and alternates → a warning for each, naming them", () =>
    Effect.gen(function*() {
      const root = yield* project
      const leaving = doing("leaves things", [
        "  writeFileSync(\"node_modules/vitest/leak.txt\", \"x\")",
        // What vitest itself leaves when it bundles a vitest.config.ts: a tool's cache, not the tests' doing (review v4-3 b).
        "  mkdirSync(\"node_modules/.vite-temp\", { recursive: true })",
        "  writeFileSync(\"node_modules/.vite-temp/vitest.config.ts.timestamp-1.mjs\", \"x\")",
        String.raw`  writeFileSync(".git/hooks/pre-commit", "#!/bin/sh\n")`,
        String.raw`  writeFileSync(".git/objects/info/alternates", ` + "`${process.env.MUTANTS_OBJECTS}\\n`)"
      ].join("\n"), ["import { mkdirSync, writeFileSync } from \"node:fs\""])
      yield* writeAll(root, { "src/strong.ts": CHANGES["src/strong.ts"], "src/strong.test.ts": leaving })
      yield* commitAll(root, "change")
      const { before, code, left, stderr, stdout } = yield* mutantsOn(root, ["--max", "2"], { env: [`MUTANTS_OBJECTS=${join(root, ".git/objects")}`] })
      expect([code, stderr]).toEqual([0, ""])
      const { warnings } = decodeReport(stdout)
      expect(warnings).toContainEqual(
        "the tests changed git state in the scratch clone (file .git/hooks/pre-commit added, file .git/objects/info/alternates added): " +
          "kills after it may be false; mutants' own git commands run no hook (core.hooksPath=/dev/null), but a test's git commands in the clone do"
      )
      expect(warnings.filter((warning) => warning.startsWith("the tests changed what the install made"))).toEqual([
        expect.stringMatching(
          /^the tests changed what the install made in the scratch clone \(node_modules\/\.pnpm\/vitest@[^/]+\/node_modules\/vitest\/leak\.txt added\): the runs after it, fallow's and the new tests', ran with the change$/u
        )
      ])
      expect(left).toEqual({ git: before, ...NO_PROCESS })
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("Fix 5: with the temporary folder inside another pnpm workspace → exit 2 naming it, before any install, and that workspace is left alone", () =>
    Effect.gen(function*() {
      const root = yield* project
      yield* writeAll(root, CHANGES)
      yield* commitAll(root, "change")
      const outer = yield* folder
      yield* writeAll(outer, {
        "package.json": JSON.stringify({ name: "outer", private: true }),
        "pnpm-workspace.yaml": "packages:\n  - \"tmp/**\"\n",
        "tmp/.keep": ""
      })
      const { before, code, left, stderr, stdout } = yield* mutantsOn(root, ["--max", "1"], { temporary: join(outer, "tmp") })
      expect([code, stdout]).toEqual([2, ""])
      expect(stderr).toMatch(/^mutants: the temporary folder \S+ is inside the workspace at \S+, which the scratch clone's install and tests would act on: set TMPDIR to a folder outside it\n$/u)
      expect(stderr).toContain(`workspace at ${outer},`)
      expect((yield* (yield* FileSystem.FileSystem).readDirectory(outer)).sort()).toEqual(["package.json", "pnpm-workspace.yaml", "tmp"])
      expect(left).toEqual({ git: before, files: [".keep"], processes: [] })
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})

describe("mutants' exit", () => {
  it.effect("review v4-2 Fix 7: what it wrote to a slow pipe is all there when the exit is 2", () =>
    Effect.gen(function*() {
      const output = join(packageDir, "dist/mutants/output.js")
      const script = [
        "const { Effect } = await import(\"effect\")",
        `const { flushed } = await import(${JSON.stringify(output)})`,
        "process.stdout.write(\"x\".repeat(1000000))",
        "await Effect.runPromise(flushed)",
        "process.exit(2)"
      ].join("; ")
      const piped = yield* exec("sh", ["-c", `node --input-type=module -e '${script}' | (sleep 1; wc -c)`], packageDir)
      expect(piped.stdout.trim()).toBe("1000000")
    }).pipe(Effect.provide(realLayer)))
})
