import { describe, expect, it } from "@effect/vitest"
import { Console, Effect, Option, Schema } from "effect"
import { TestConsole } from "effect/testing"
import { GitFailed } from "../platform/index.ts"
import { gitLayer } from "../platform/testing/index.ts"
import { cli } from "./index.ts"
import { BASE, commands, HEAD, LOCKED, ONE, platformOf, rawCalls, reported } from "./testing/index.ts"
import type { Project } from "./testing/index.ts"

/** The command line: its flags, what it prints where, and its exit code. */

const VERSION = "1.2.3"

/** Runs the command line with a console of its own: its exit code and what it printed. */
const printed = (argv: ReadonlyArray<string>) =>
  Effect.gen(function*() {
    const console = yield* TestConsole.make
    const code = yield* cli(argv, VERSION).pipe(Effect.provideService(Console.Console, console))
    return { code, stdout: (yield* console.logLines).join("\n"), stderr: (yield* console.errorLines).join("\n") }
  })

const SOURCE = "src/weak.ts"
const TEST_FILE = "src/weak.test.ts"
/** What an install leaves when nothing makes git ignore node_modules: far more paths than one line holds. */
const MANY = Array.from({ length: 1200 }, (_, at) => `node_modules/.pnpm/package-${at}/index.js`)

/** A branch that changes a source file and its test; fallow reports ONE, and the test is the same at the base. */
const PROJECT: Project = {
  head: { ...LOCKED, [SOURCE]: "export const big = (n: number) => n > 10\n", [TEST_FILE]: "test" },
  base: { ...LOCKED, [TEST_FILE]: "test" },
  changed: { [SOURCE]: "@@ -0,0 +1 @@", [TEST_FILE]: "@@ -0,0 +1 @@" },
  vitest: () => ({ tests: { [TEST_FILE]: { "is a boolean": "passed" } } })
}

const onProject = (project: Project = PROJECT) => Effect.provide(platformOf(project))

/** The report's warnings, from its JSON. */
const warningsOf = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ warnings: Schema.Array(Schema.String) })))

/** fallow's arguments in each call, after node and its bin. */
const fallowArgs = Effect.map(rawCalls, (calls) =>
  calls.flatMap((call) => {
    const at = call.findIndex((arg) => arg.endsWith("/bin/fallow"))
    return at === -1 ? [] : [call.slice(at + 1)]
  }))

describe("mutants: the report", () => {
  it.effect("goes to stdout, for people unless --format says json; the exit code is 0 though mutants survived", () =>
    Effect.gen(function*() {
      const human = yield* printed([])
      expect([human.code, human.stderr]).toEqual([0, ""])
      expect(human.stdout.split("\n").slice(0, 3)).toEqual([
        "mutants, f2b5942 → 1efa5b1: 15 of 19 run (fallow 3.52.0, every vitest project)",
        "  killed 6 · survived 6 · timeout 1 · error 2 · no coverage 2 · pruned 2",
        "survived  src/slow.ts:3:12  relational-operator  < → !="
      ])
      const json = yield* printed(["--format", "json"])
      expect([json.code, json.stderr]).toEqual([0, ""])
      expect(JSON.parse(json.stdout)).toMatchObject({
        schemaVersion: 1,
        base: BASE,
        head: HEAD,
        engine: { name: "fallow", version: "3.52.0" },
        sampled: { mutants: 19, run: 15, notRun: 0, max: 60 },
        summary: { killed: 6, survived: 6, timeout: 1, error: 2, noCoverage: 2, pruned: 2 },
        newTests: [],
        newTestsUnavailableFiles: [],
        notRun: { uncommitted: [], skipped: [] },
        warnings: []
      })
    }).pipe(onProject()))

  it.effect("fallow's score gate (its exit 1 with a report) is said once, and the exit code stays 0", () =>
    Effect.gen(function*() {
      const { code, stdout } = yield* printed([])
      expect(code).toBe(0)
      expect(stdout.split("\n").filter((line) => line.includes("score gate"))).toEqual([
        "fallow's score gate failed (a minimum score in the committed fallow config); mutants only reports it"
      ])
    }).pipe(onProject({ ...PROJECT, fallow: () => reported(ONE, 1) })))

  it.effect("has no new tests when they can't be told: the reason is on stderr and in the json, and the exit code is still 0", () =>
    Effect.gen(function*() {
      const reason = "f2b5942 has no pnpm-lock.yaml, and its scratch clone is installed from that"
      const human = yield* printed([])
      expect([human.code, human.stderr]).toEqual([0, `new tests unavailable: ${reason}`])
      expect(human.stdout).toContain(`new tests: not measured (${reason})`)
      const json = yield* printed(["--format=json"])
      expect(JSON.parse(json.stdout)).toMatchObject({ newTests: [], newTestsUnavailable: reason })
    }).pipe(onProject({ ...PROJECT, base: {} })))

  it.effect("runs in one clone of HEAD: the install, the related run, fallow, then the runs that find the new tests", () =>
    Effect.gen(function*() {
      yield* printed([])
      expect(yield* commands).toEqual([
        "git clone (head)",
        "pnpm install (head)",
        `vitest (head) related ${SOURCE}`,
        expect.stringMatching(
          new RegExp(`^fallow \\(head\\) mutation --changed-since ${BASE} --diff-file /\\S+/mutated\\.diff --max-mutants 60 --no-cache --format json --quiet$`, "u")
        ),
        `vitest (head) run ${TEST_FILE}`,
        "git clone (base)",
        "pnpm install (base)",
        `vitest (base) run ${TEST_FILE}`
      ])
    }).pipe(onProject()))

  it.effect("review v4-5: fallow's --diff-file has the changed source's patch, and not a test's or a test helper's, so none takes a place of --max", () => {
    const HELPER = "src/testing/helper.ts"
    const patches: Array<string> = []
    return Effect.gen(function*() {
      yield* printed([])
      expect(patches).toEqual(["+++ b/src/weak.ts\n@@ -0,0 +1 @@\n"])
    }).pipe(onProject({
      ...PROJECT,
      head: { ...PROJECT.head, [HELPER]: "helper" },
      changed: {
        [SOURCE]: "+++ b/src/weak.ts\n@@ -0,0 +1 @@",
        [TEST_FILE]: "+++ b/src/weak.test.ts\n@@ -0,0 +1 @@",
        [HELPER]: `+++ b/${HELPER}\n@@ -0,0 +1 @@`
      },
      fallow: (_, patch) => {
        patches.push(patch)
        return reported(ONE)
      }
    }))
  })
})

describe("mutants: the scratch clone (review v4-1 Fix 3 and 4)", () => {
  it.effect("is installed with the packages copied from the store, never linked to it", () =>
    Effect.gen(function*() {
      yield* printed([])
      const installs = (yield* rawCalls).filter((call) => call.includes("pnpm") && call.includes("install"))
      expect(installs).toHaveLength(2)
      for (const call of installs) {
        expect(call).toContain("--package-import-method=copy")
      }
    }).pipe(onProject()))

  it.effect("review v4-2 Fix 5: a commit without a pnpm-workspace.yaml of its own is installed with --ignore-workspace", () =>
    Effect.gen(function*() {
      yield* printed([])
      const installs = (yield* rawCalls).filter((call) => call.includes("pnpm") && call.includes("install"))
      expect(installs).toHaveLength(2)
      expect(installs.map((call) => call.includes("--ignore-workspace"))).toEqual([true, true])
    }).pipe(onProject()))

  it.effect("review v4-2 Fix 5: one with a pnpm-workspace.yaml is installed as its workspace", () =>
    Effect.gen(function*() {
      yield* printed([])
      const installs = (yield* rawCalls).filter((call) => call.includes("pnpm") && call.includes("install"))
      expect(installs).toHaveLength(2)
      expect(installs.map((call) => call.includes("--ignore-workspace"))).toEqual([false, false])
    }).pipe(onProject({
      ...PROJECT,
      head: { ...PROJECT.head, "pnpm-workspace.yaml": "packages: []\n" },
      base: { ...PROJECT.base, "pnpm-workspace.yaml": "packages: []\n" }
    })))

  it.effect("is put back with every file git ignores removed too, but for what the install made", () =>
    Effect.gen(function*() {
      yield* printed([])
      const cleans = (yield* rawCalls).filter((call) => call[0] === "git" && call.includes("clean"))
      expect(cleans.length).toBeGreaterThan(0)
      for (const call of cleans) {
        expect(call.slice(call.indexOf("clean"))).toEqual(["clean", "-ffdx", "--quiet", "-e", "/node_modules/"])
      }
    }).pipe(onProject()))
})

/** Where git says the project is, for a git of the test's own. */
const locate = () => Effect.succeed({ toplevel: "/p", gitDir: "/p/.git", commonDir: "/p/.git", prefix: "" })

const noBase = (base: string, why = `no ${base}`) =>
  `mutants: base not found: HEAD and ${base} (or origin/${base}) have no merge-base here (${why}). ` +
  "Pass --base with a branch, tag or commit this clone has (git branch -a lists them), or fetch more history into a shallow clone"

describe("mutants: flags", () => {
  it.effect("--max goes to fallow as --max-mutants, 60 unless given, and --max 0 passes none: all", () =>
    Effect.gen(function*() {
      yield* printed([])
      yield* printed(["--max", "7"])
      yield* printed(["--max", "0"])
      const limits = (yield* fallowArgs).map((args) => args.includes("--max-mutants") ? args[args.indexOf("--max-mutants") + 1] : "none")
      expect(limits).toEqual(["60", "7", "none"])
    }).pipe(onProject()))

  it.effect("--vitest-project names one project, to fallow (--runner-project) and to every vitest run (--project); without it, none", () =>
    Effect.gen(function*() {
      const projects = Effect.map(rawCalls, (calls) =>
        calls.flatMap((call) => call.filter((arg, at) => arg.startsWith("--project") || call[at - 1] === "--runner-project")))
      yield* printed([])
      expect(yield* projects).toEqual([])
      yield* printed(["--vitest-project", "unit"])
      expect(yield* projects).toEqual(["--project=unit", "unit", "--project=unit", "--project=unit"])
    }).pipe(onProject()))

  it.effect("--base is main unless it is given; one HEAD shares nothing with is the end", () =>
    Effect.gen(function*() {
      expect(yield* printed([])).toEqual({ code: 2, stdout: "", stderr: noBase("main") })
      expect(yield* printed(["--base", "stack/1"])).toEqual({ code: 2, stdout: "", stderr: noBase("stack/1") })
    }).pipe(
      Effect.provide(gitLayer({
        locate,
        head: () => Effect.succeed(Option.some(HEAD)),
        mergeBase: (_root, ref) => Effect.fail(new GitFailed({ args: [], message: `no ${ref}` }))
      })),
      onProject()
    ))

  it.effect("with no local main but an origin/main, as in a CI checkout of a pull request, it counts from origin/main, as check does", () =>
    Effect.gen(function*() {
      const { code, stdout } = yield* printed(["--format", "json"])
      expect(code).toBe(0)
      expect(JSON.parse(stdout)).toMatchObject({ base: BASE })
    }).pipe(onProject({ ...PROJECT, refs: ["origin/main"] })))

  it.effect("R2-Fix 14: --help says what it is for, that nothing runs it by itself, the risk, and each flag's default", () =>
    Effect.gen(function*() {
      const { code, stderr, stdout } = yield* printed(["--help"])
      expect([code, stderr]).toEqual([0, ""])
      const said = stdout.replaceAll(/\s+/gu, " ")
      expect(said).toContain("run it by hand, before review. Neither the guard's check at Stop nor CI runs it.")
      // review v4-1 Fix 9: the exit codes as they are, a report printed with a 2 included.
      expect(said).toContain(
        "It exits 0 with the report, whatever the report says, fallow's own score gate included; 2 when it can't make a " +
          "report, or when fallow couldn't run: the report is still printed then, and says why."
      )
      expect(said).not.toContain("never fails")
      // The orchestrator's ruling on review v4-1's For you 2: --vitest-project is how to match fallow's runner selection.
      expect(said).toContain("A committed fallow config that sets mutation.runnerProjects or mutation.runnerConfig limits fallow only")
      expect(said).toContain(
        "The tests run with your rights, your network and the tokens in your environment: a mutant that turns off a check in " +
          "the code they run can make that code publish, delete or send what it otherwise wouldn't."
      )
      expect(said).toContain("Default: main, or origin/main when there is no local main.")
      expect(said).toContain("0 runs all. Default: 60.")
      expect(said).toContain("Default: human.")
      expect(said).not.toMatch(/Gate|--harness/u)
      expect((yield* printed(["--version"])).stdout).toContain(VERSION)
    }).pipe(onProject()))
})

describe("mutants: when it can't run", () => {
  it.effect.each<readonly [name: string, argv: ReadonlyArray<string>, stderr: string]>([
    ["an unknown flag", ["--bogus"], "mutants: Unrecognized flag: --bogus in command mutants"],
    ["--harness, which 0.10.0 doesn't have", ["--harness", "a.test.ts"], "mutants: Unrecognized flag: --harness in command mutants"],
    ["a --max below 0", ["--max", "-1"], "mutants: Invalid value for flag --max: \"-1\". Expected: --max is a whole number from 0 up, not -1"],
    ["a --max that isn't whole", ["--max", "1.5"], "mutants: Invalid value for flag --max: \"1.5\". Expected an integer"],
    ["an unknown --format", ["--format", "xml"], "mutants: Invalid value for flag --format: \"xml\". Expected: \"human\" | \"json\""]
  ])("%s → exit 2, one line on stderr, nothing on stdout, and nothing is run", ([, argv, stderr]) =>
    Effect.gen(function*() {
      expect(yield* printed(argv)).toEqual({ code: 2, stdout: "", stderr })
      expect(yield* commands).toEqual([])
    }).pipe(onProject()))

  it.effect("R2-Fix 6: fallow's exit 2 (an unknown --vitest-project) → exit 2 and one stderr line that names the project", () =>
    Effect.gen(function*() {
      const { code, stderr, stdout } = yield* printed(["--vitest-project", "nosuch"])
      expect([code, stdout]).toEqual([2, ""])
      expect(stderr).toBe("mutants: fallow mutation exited 2: the mutation companion init failed: The filter matched no projects: nosuch.")
    }).pipe(onProject({
      ...PROJECT,
      fallow: () => ({
        stdout: JSON.stringify({ error: true, message: "the mutation companion init failed: The filter matched no projects: nosuch." }),
        stderr: "",
        code: 2
      })
    })))

  it.effect("a fallow that isn't in the clone never starts: engine.version null, the reason in warnings, and exit 2", () =>
    Effect.gen(function*() {
      const { code, stderr, stdout } = yield* printed(["--format", "json"])
      expect(code).toBe(2)
      // Node looks for fallow in the folders above the clone too: one found there is outside the clone, and refused.
      const why = /fallow didn't run: (?:fallow isn't installed in the scratch clone \(from package\.json\)|the scratch clone's fallow is outside it: \S+)/u
      expect(stderr).toMatch(new RegExp(`^mutants: ${why.source}$`, "u"))
      expect(JSON.parse(stdout)).toMatchObject({ engine: { name: "fallow", version: null }, mutants: [], newTestsUnavailable: "fallow didn't run" })
      expect(warningsOf(stdout).warnings).toEqual([expect.stringMatching(new RegExp(`^${why.source}$`, "u"))])
    }).pipe(onProject({ ...PROJECT, installsFallow: false })))
})

describe("mutants: when the install in the clone, or git, fails", () => {
  it.effect("an install that fails → exit 2 with pnpm's message on one line; R2-Fix 11: an out-of-date lockfile gets the advice", () =>
    Effect.gen(function*() {
      const { code, stderr, stdout } = yield* printed(["--format", "json"])
      expect([code, stdout]).toEqual([2, ""])
      expect(stderr).toBe(
        "mutants: pnpm install failed in the scratch clone of 1efa5b1: ERR_PNPM_OUTDATED_LOCKFILE Cannot install with \"frozen-lockfile\"; " +
          "update and commit pnpm-lock.yaml"
      )
      expect((yield* commands).filter((line) => !line.startsWith("git") && !line.startsWith("pnpm"))).toEqual([])
    }).pipe(onProject({
      ...PROJECT,
      install: () => ({ stdout: "Progress: 1\n ERR_PNPM_OUTDATED_LOCKFILE  Cannot install with \"frozen-lockfile\"\n", stderr: "", code: 1 })
    })))

  it.effect("an install that changes a tracked file → exit 2, naming it, before any test runs", () =>
    Effect.gen(function*() {
      expect(yield* printed([])).toEqual({
        code: 2,
        stdout: "",
        stderr: "mutants: the install left the scratch clone dirty; update and commit pnpm-lock.yaml, and make git ignore the files it made " +
          "in .gitignore. it changed the lockfile: pnpm-lock.yaml; it made files outside node_modules git doesn't ignore: made.txt"
      })
      expect((yield* commands).filter((line) => line.startsWith("vitest") || line.startsWith("fallow"))).toEqual([])
    }).pipe(onProject({ ...PROJECT, dirty: " M pnpm-lock.yaml\0?? made.txt\0" })))

  it.effect("review v4-2 Fix 13: an install whose node_modules git doesn't ignore → exit 2, saying to ignore node_modules", () =>
    Effect.gen(function*() {
      expect(yield* printed([])).toEqual({
        code: 2,
        stdout: "",
        stderr: "mutants: the install left the scratch clone dirty; add node_modules to .gitignore. " +
          "it made files under node_modules git doesn't ignore: node_modules/.pnpm-workspace-state-v1.json"
      })
    }).pipe(onProject({ ...PROJECT, dirty: "?? node_modules/.pnpm-workspace-state-v1.json\0" })))

  it.effect("review v4-3 e: with no .gitignore, the advice comes first and the paths are cut to five and a count of the rest", () =>
    Effect.gen(function*() {
      const { code, stderr, stdout } = yield* printed([])
      expect([code, stdout]).toEqual([2, ""])
      expect(stderr).toBe(
        "mutants: the install left the scratch clone dirty; add node_modules to .gitignore. it made files under node_modules git doesn't ignore: " +
          `${MANY.slice(0, 5).join(", ")} and 1195 more`
      )
    }).pipe(onProject({ ...PROJECT, dirty: MANY.map((path) => `?? ${path}\0`).join("") })))

  it.effect("review v4-4: files made outside node_modules get their own advice and list, not hidden behind node_modules' cap", () =>
    Effect.gen(function*() {
      const { code, stderr, stdout } = yield* printed([])
      expect([code, stdout]).toEqual([2, ""])
      expect(stderr).toBe(
        "mutants: the install left the scratch clone dirty; add node_modules to .gitignore, and make git ignore the files it made in .gitignore. " +
          `it made files under node_modules git doesn't ignore: ${MANY.slice(0, 5).join(", ")} and 1195 more; ` +
          "it made files outside node_modules git doesn't ignore: build/out.js"
      )
    }).pipe(onProject({ ...PROJECT, dirty: [...MANY.map((path) => `?? ${path}\0`), "?? build/out.js\0"].join("") })))

  it.effect("review v4-4: a tracked file other than the lockfile gets no lockfile advice", () =>
    Effect.gen(function*() {
      expect(yield* printed([])).toEqual({
        code: 2,
        stdout: "",
        stderr: "mutants: the install left the scratch clone dirty; commit the tracked files as the install leaves them, or stop its scripts " +
          "changing them. it changed tracked files: src/generated.ts"
      })
    }).pipe(onProject({ ...PROJECT, dirty: " M src/generated.ts\0" })))

  it.effect("outside a git repository → exit 2 with git's message", () =>
    Effect.gen(function*() {
      expect(yield* printed([])).toEqual({ code: 2, stdout: "", stderr: "mutants: git failed: gitLayer: locate is not scripted" })
    }).pipe(Effect.provide(gitLayer({})), onProject()))

  it.effect("in a repository without a commit → exit 2", () =>
    Effect.gen(function*() {
      expect(yield* printed([])).toEqual({ code: 2, stdout: "", stderr: "mutants: HEAD has no commit yet" })
    }).pipe(Effect.provide(gitLayer({ locate, head: () => Effect.succeed(Option.none()) })), onProject()))
})

describe("mutants: systemd scopes (P3)", () => {
  const RUNNING = { stdout: "degraded\n", stderr: "", code: 1 }

  /** The scope each child ran in, and each scope killed, in order. */
  const scopes = Effect.map(rawCalls, (calls) =>
    calls.flatMap(([cmd, ...args]) => {
      if (cmd === "systemd-run") {
        // What runs in the scope, after the sh line that puts its output in files (INTO_FILES).
        return [`run ${args.find((arg) => arg.startsWith("--unit="))?.slice(7)} ${args[args.indexOf("--") + 7]}`]
      }
      return cmd === "systemctl" && args.includes("kill") ? [`kill ${args.at(-1)}`] : []
    }))

  it.effect("with a user systemd (degraded counts), each child runs in a scope of its own, killed when it ends", () =>
    Effect.gen(function*() {
      const { code } = yield* printed([])
      expect(code).toBe(0)
      const seen = yield* scopes
      const units = seen.filter((line) => line.startsWith("run")).map((line) => line.split(" ")[1] ?? "")
      expect(units).toHaveLength(6)
      expect(new Set(units).size).toBe(6)
      expect(units.every((unit) => /^standard-mutants-[0-9a-f]{8}-\d+$/u.test(unit))).toBe(true)
      expect(seen).toEqual(units.flatMap((unit, at) => [
        `run ${unit} ${["pnpm", "env", "env", "env", "pnpm", "env"][at]}`,
        `kill ${unit}.scope`
      ]))
    }).pipe(onProject({ ...PROJECT, systemd: RUNNING })))

  it.effect("a scope that's already gone is fine; one that couldn't be killed is a warning naming it", () =>
    Effect.gen(function*() {
      const { code, stdout } = yield* printed(["--format", "json"])
      expect(code).toBe(0)
      const { warnings } = warningsOf(stdout)
      expect(warnings.length).toBeGreaterThan(0)
      expect(warnings.every((line) => /^couldn't kill the systemd scope standard-mutants-\w+-\d+\.scope: Access denied$/u.test(line))).toBe(true)
    }).pipe(onProject({ ...PROJECT, systemd: RUNNING, kill: { stdout: "", stderr: "Access denied", code: 1 } })))

  it.effect("without one, nothing runs under systemd-run", () =>
    Effect.gen(function*() {
      yield* printed([])
      expect(yield* scopes).toEqual([])
    }).pipe(onProject()))
})
