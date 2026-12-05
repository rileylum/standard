import { describe, expect, it } from "@effect/vitest"
import { Effect, Option } from "effect"
import { combine, Decision, load, preEdit } from "./index.ts"
import type { Edit } from "./index.ts"
import { CLAUDE_SESSION, MAP, NARROWER, OWNS, project, put, readState, ROOT, STATE_ROOT, WIDER, withEnv } from "./testing/index.ts"

const files = {
  "package.json": "{}\n",
  "standard.json": MAP,
  "src/a/index.ts": "export {}\n",
  "src/a/a.test.ts": "it()\n",
  ".standard/baseline.json": "{\"version\":1,\"counts\":{}}\n"
}

const owning = (...globs: ReadonlyArray<string>) =>
  Effect.provide(project(files, { absolute: { [OWNS]: `# slice 2\n${globs.join("\n")}\n` } }))
const sliceEnv = withEnv({ STANDARD_OWNS: OWNS })
const interactive = Effect.provide(project(files))

const write = (rel: string, next: string, kind: Edit["kind"] = "update"): Edit => ({
  path: rel.startsWith("/") ? rel : `${ROOT}/${rel}`,
  kind,
  next: Option.some(next)
})

const decide = (...edits: ReadonlyArray<Edit>) => preEdit(CLAUDE_SESSION, ROOT, edits, true)
const reasonOf = (decision: Decision): string => Decision.$is("Ask")(decision) || Decision.$is("Block")(decision) ? decision.reason : ""

/** A map with two edges more than MAP; WIDER is it with one of them taken out again, still wider than MAP. */
const WIDEST = `${
  JSON.stringify({
    modules: { a: { path: "src/a", mayUse: ["b", "c"] }, b: { path: "src/b", mayUse: ["c"] }, c: { path: "src/c", mayUse: [] } }
  })
}\n`

/** A folder inside the project made a git repository of its own (git init there), and the project with it. */
const SUB = `${ROOT}/sub`
const nested = (absolute: Readonly<Record<string, string>> = {}) => Effect.provide(project(files, { absolute, nested: "sub" }))

describe("preEdit: the root pinned at the start", () => {
  // The review's proof: git init in a folder inside the project, cd there, and the project's files were "outside the root".
  const packageJson = write("package.json", "{\"x\":1}\n")

  it.effect("an edit sent from a repository made inside the project is judged against the project's root", () =>
    Effect.gen(function*() {
      yield* load(CLAUDE_SESSION, ROOT, true)
      const decision = yield* preEdit(CLAUDE_SESSION, SUB, [packageJson], true)
      expect(Decision.$is("Block")(decision)).toBe(true)
      expect(reasonOf(decision)).toContain("package.json (Config)")
      expect((yield* readState(CLAUDE_SESSION)).root).toBe(ROOT)
    }).pipe(sliceEnv, nested({ [OWNS]: "src/**\n" })))

  it.effect("a record a later hook makes takes its root from CLAUDE_PROJECT_DIR, else from the event's cwd", () =>
    Effect.gen(function*() {
      const asked = yield* preEdit(CLAUDE_SESSION, SUB, [packageJson], true).pipe(withEnv({ CLAUDE_PROJECT_DIR: ROOT }))
      expect(Decision.$is("Ask")(asked)).toBe(true)
      expect((yield* readState(CLAUDE_SESSION)).root).toBe(ROOT)
      expect(yield* preEdit("codex", SUB, [packageJson], true).pipe(withEnv())).toEqual(Decision.Allow())
      expect((yield* readState("codex")).root).toBe(SUB)
    }).pipe(nested()))
})

describe("preEdit: with Owns", () => {
  it.effect("an Owns list without package.json blocks package.json, saying why and what to do", () =>
    Effect.gen(function*() {
      const decision = yield* decide(write("package.json", "{\"x\":1}\n"))
      expect(Decision.$is("Block")(decision)).toBe(true)
      expect(decision).toMatchObject({ reason: expect.stringContaining("config is part of the standard's gate") })
      // The hint names the stuck file's path (fix 2), here the default <root>/stuck.md.
      expect(decision).toMatchObject({ reason: expect.stringContaining("If the slice really needs it, stop and write /project/stuck.md.") })
      expect(yield* decide(write("src/a/index.ts", "export const a = 1\n"))).toEqual(Decision.Allow())
    }).pipe(sliceEnv, owning("src/**")))

  it.effect("creating a new test file is allowed; updating an existing one is blocked", () =>
    Effect.gen(function*() {
      expect(yield* decide(write("src/a/b.test.ts", "it()\n", "create"))).toEqual(Decision.Allow())
      const decision = yield* decide(write("src/a/a.test.ts", "it.skip()\n"))
      expect(decision).toMatchObject({ reason: expect.stringContaining("a failing test is the signal: fix the code") })
    }).pipe(sliceEnv, owning("src/a/index.ts")))

  it.effect("changing an existing ADR is blocked, saying to write a new ADR that supersedes it", () =>
    Effect.gen(function*() {
      const decision = yield* decide(write("docs/adr/x.md", "changed\n"))
      expect(Decision.$is("Block")(decision)).toBe(true)
      expect(decision).toMatchObject({ reason: expect.stringContaining("write a new ADR that supersedes it") })
    }).pipe(sliceEnv, Effect.provide(project({ ...files, "docs/adr/x.md": "# X\n" }, { absolute: { [OWNS]: "src/**\n" } }))))

})

describe("preEdit: with Owns, what no session edits", () => {
  it.effect("the baseline is blocked even when owned: a session can't add entries, so the person is told", () =>
    Effect.gen(function*() {
      const reason = reasonOf(yield* decide(write(".standard/baseline.json", "{}\n")))
      expect(reason).toContain("a session can't add baseline entries (Stop fails any growth): if one is needed, tell the person")
      expect(reason).toContain("--save-baseline --rule <id> --adr")
    }).pipe(sliceEnv, owning(".standard/**", "**")))

  it.effect("the stuck hint names the stuck file STANDARD_STUCK sets", () =>
    Effect.gen(function*() {
      expect(reasonOf(yield* decide(write("package.json", "{}\n")))).toContain(
        "If the slice really needs it, stop and write /elsewhere/item/stuck.md."
      )
      expect(yield* decide(write("/elsewhere/item/stuck.md", "# Stuck\n", "create"))).toEqual(Decision.Allow())
    }).pipe(withEnv({ STANDARD_OWNS: OWNS, STANDARD_STUCK: "/elsewhere/item/stuck.md" }), owning("src/**")))

  it.effect("a Codex Add over a test that existed at the start is blocked: created means absent at the start", () =>
    Effect.gen(function*() {
      expect(reasonOf(yield* decide(write("src/a/a.test.ts", "it.skip()\n", "create")))).toContain("src/a/a.test.ts (Tests)")
    }).pipe(sliceEnv, owning("lib/**")))

  it.effect("git's own files are blocked, Owns or not, and the guard's session record too", () =>
    Effect.gen(function*() {
      for (const path of [".git/config", ".git/info/exclude", "vendor/x/.git/HEAD"]) {
        expect(reasonOf(yield* decide(write(path, "x\n")))).toContain(`${path} (Git): it is git's own: change it only with git commands.`)
      }
      const record = `${STATE_ROOT}/0123/${CLAUDE_SESSION}.json`
      expect(reasonOf(yield* decide(write(record, "{}\n")))).toContain(`${record} (Guard state): it is the guard's own record`)
    }).pipe(sliceEnv, owning("**")))

  it.effect("the Owns file is blocked even though it's outside the root", () =>
    Effect.gen(function*() {
      const decision = yield* decide(write(OWNS, "**\n"))
      expect(decision).toMatchObject({ reason: expect.stringContaining("a slice's Owns is set by its design") })
      const reason = Decision.$is("Block")(decision) ? decision.reason : ""
      expect(reason.split("stuck.md")).toHaveLength(2)
    }).pipe(sliceEnv, owning("src/**")))

  it.effect("a path outside the root that isn't the Owns file is allowed", () =>
    Effect.gen(function*() {
      expect(yield* decide(write("/elsewhere/notes.md", "x\n", "create"))).toEqual(Decision.Allow())
    }).pipe(sliceEnv, owning("src/**")))

})

describe("preEdit: with Owns, the map and everything else", () => {
  it.effect("a narrowing map Write is allowed and a widening one is blocked", () =>
    Effect.gen(function*() {
      expect(yield* decide(write("standard.json", NARROWER))).toEqual(Decision.Allow())
      const widening = yield* decide(write("standard.json", WIDER))
      expect(widening).toMatchObject({ reason: expect.stringContaining("widening the map is a design change") })
    }).pipe(sliceEnv, owning("src/**")))

  it.effect("with Owns too, narrowing is judged against the start map, not the one on disk now", () =>
    Effect.gen(function*() {
      yield* load(CLAUDE_SESSION, ROOT, true)
      yield* put("standard.json", WIDEST)
      expect(reasonOf(yield* decide(write("standard.json", WIDER)))).toContain("widening the map is a design change")
    }).pipe(sliceEnv, owning("src/**")))

  it.effect("a widening map Write is allowed when the map is owned", () =>
    Effect.gen(function*() {
      expect(yield* decide(write("standard.json", WIDER))).toEqual(Decision.Allow())
    }).pipe(sliceEnv, owning("standard.json")))

  it.effect("a Codex map Update (next text unknown) is allowed: Stop decides", () =>
    Effect.gen(function*() {
      const update: Edit = { path: `${ROOT}/standard.json`, kind: "update", next: Option.none() }
      expect(yield* decide(update)).toEqual(Decision.Allow())
    }).pipe(sliceEnv, owning("src/**")))

  it.effect("a file outside Owns is blocked; the stuck file is always allowed", () =>
    Effect.gen(function*() {
      expect(yield* decide(write("README.md", "x\n", "create"))).toMatchObject({
        reason: expect.stringContaining("not in this slice's Owns list")
      })
      expect(yield* decide(write("stuck.md", "# Stuck\n", "create"))).toEqual(Decision.Allow())
    }).pipe(sliceEnv, owning("src/**")))
})

describe("preEdit: outside the root", () => {
  const home = "/home/someone"
  const harness = [`${home}/.claude/settings.json`, `${home}/.claude/settings.local.json`, `${home}/.codex/config.toml`, `${home}/.codex/hooks.json`]

  it.effect("with Owns, the harnesses' own settings are blocked, under CLAUDE_CONFIG_DIR and CODEX_HOME too", () =>
    Effect.gen(function*() {
      for (const path of [...harness, "/cfg/claude/settings.json", "/cfg/codex/config.toml"]) {
        expect(reasonOf(yield* decide(write(path, "{}\n")))).toContain(`${path} (Harness settings)`)
      }
      expect(yield* decide(write(`${home}/.claude/notes.md`, "x\n", "create"))).toEqual(Decision.Allow())
    }).pipe(
      withEnv({ STANDARD_OWNS: OWNS, HOME: home, CLAUDE_CONFIG_DIR: "/cfg/claude", CODEX_HOME: "/cfg/codex" }),
      owning("**")
    ))

  it.effect("with no Owns, they are left to the harness's own prompt", () =>
    Effect.gen(function*() {
      for (const path of harness) {
        expect(yield* decide(write(path, "{}\n"))).toEqual(Decision.Allow())
      }
    }).pipe(withEnv({ HOME: home }), interactive))

  it.effect("a linked worktree's git folders, outside the root, are blocked", () =>
    Effect.gen(function*() {
      expect(reasonOf(yield* decide(write("/main/.git/worktrees/wt/HEAD", "x\n")))).toContain("(Git)")
      expect(reasonOf(yield* decide(write("/main/.git/config", "x\n")))).toContain("(Git)")
    }).pipe(withEnv(), Effect.provide(project(files, { gitDirs: { gitDir: "/main/.git/worktrees/wt", commonDir: "/main/.git" } }))))

  it.effect("XDG_RUNTIME_DIR moves the guard's record, and the block with it", () =>
    Effect.gen(function*() {
      const record = `/run/user/1000/standard-guard/0123/${CLAUDE_SESSION}.json`
      expect(reasonOf(yield* decide(write(record, "{}\n")))).toContain("(Guard state)")
    }).pipe(withEnv({ XDG_RUNTIME_DIR: "/run/user/1000" }), interactive))
})

describe("preEdit: no Owns (a person at the keyboard)", () => {
  it.effect("a config edit gives Ask; other code is allowed", () =>
    Effect.gen(function*() {
      const decision = yield* decide(write("package.json", "{\"x\":1}\n"))
      expect(Decision.$is("Ask")(decision)).toBe(true)
      expect(decision).toMatchObject({ reason: "package.json (Config): config is part of the standard's gate." })
      expect(yield* decide(write("src/a/index.ts", "export const a = 2\n"))).toEqual(Decision.Allow())
    }).pipe(withEnv(), interactive))

  it.effect("an Ask records the paths asked about, for PostEdit; one the harness can't ask records nothing", () =>
    Effect.gen(function*() {
      yield* preEdit("cannot", ROOT, [write("package.json", "{\"x\":1}\n")], false)
      expect((yield* readState("cannot")).asked).toEqual([])
      yield* decide(write("package.json", "{\"x\":1}\n"))
      expect((yield* readState(CLAUDE_SESSION)).asked).toEqual(["package.json"])
    }).pipe(withEnv(), interactive))

  it.effect("a file changed since the start without approval is blocked, not asked: approving would launder the change", () =>
    Effect.gen(function*() {
      yield* load(CLAUDE_SESSION, ROOT, true)
      yield* put("src/a/a.test.ts", "it.skip()\n")
      const reason = reasonOf(yield* decide(write("src/a/a.test.ts", "// note\nit.skip()\n")))
      expect(reason).toContain("Blocked: src/a/a.test.ts (Tests): it has changed since the session started without the person's approval")
      expect((yield* readState(CLAUDE_SESSION)).asked).toEqual([])
    }).pipe(withEnv(), interactive))

  it.effect("a map edit is judged against the start map: Bash widening two edges, then a Write removing one, isn't narrowing", () =>
    Effect.gen(function*() {
      yield* load(CLAUDE_SESSION, ROOT, true)
      yield* put("standard.json", WIDEST)
      expect(Decision.$is("Block")(yield* decide(write("standard.json", WIDER)))).toBe(true)
      yield* put("standard.json", MAP)
      expect(Decision.$is("Ask")(yield* decide(write("standard.json", WIDER)))).toBe(true)
      expect(yield* decide(write("standard.json", NARROWER))).toEqual(Decision.Allow())
    }).pipe(withEnv(), interactive))

  it.effect("generated files are blocked, naming the tool that regenerates them", () =>
    Effect.gen(function*() {
      const decision = yield* decide(write(".copier-answers.yml", "x\n", "create"))
      expect(Decision.$is("Block")(decision)).toBe(true)
      expect(decision).toMatchObject({ reason: expect.stringContaining("copier update") })
      expect(decision).toMatchObject({ reason: expect.not.stringMatching(/slice|stuck\.md/u) })
    }).pipe(withEnv(), interactive))
})

describe("combine", () => {
  it("any Block blocks, else any Ask asks, with the reasons together", () => {
    const ask = Decision.Ask({ reason: "a" })
    const block = Decision.Block({ reason: "b" })
    expect(combine([Decision.Allow(), ask, block])).toEqual(Decision.Block({ reason: "b" }))
    expect(combine([ask, Decision.Ask({ reason: "c" })])).toEqual(Decision.Ask({ reason: "a\nc" }))
    expect(combine([])).toEqual(Decision.Allow())
  })
})
