import { describe, expect, it } from "@effect/vitest"
import { Effect, Option } from "effect"
import { combine, Decision, preEdit } from "./index.ts"
import type { Edit } from "./index.ts"
import { CLAUDE_SESSION, MAP, NARROWER, OWNS, project, ROOT, WIDER, withEnv } from "./testing/index.ts"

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

const decide = (...edits: ReadonlyArray<Edit>) => preEdit(CLAUDE_SESSION, ROOT, edits)

describe("preEdit: with Owns", () => {
  it.effect("an Owns list without package.json blocks package.json, saying why and what to do", () =>
    Effect.gen(function*() {
      const decision = yield* decide(write("package.json", "{\"x\":1}\n"))
      expect(Decision.$is("Block")(decision)).toBe(true)
      expect(decision).toMatchObject({ reason: expect.stringContaining("config is part of the standard's gate") })
      expect(decision).toMatchObject({ reason: expect.stringContaining("If the slice really needs it, stop and write stuck.md.") })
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

  it.effect("the baseline is blocked even when owned", () =>
    Effect.gen(function*() {
      const decision = yield* decide(write(".standard/baseline.json", "{}\n"))
      expect(decision).toMatchObject({ reason: expect.stringContaining("--save-baseline --rule <id> --adr") })
    }).pipe(sliceEnv, owning(".standard/**", "**")))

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

  it.effect("a narrowing map Write is allowed and a widening one is blocked", () =>
    Effect.gen(function*() {
      expect(yield* decide(write("standard.json", NARROWER))).toEqual(Decision.Allow())
      const widening = yield* decide(write("standard.json", WIDER))
      expect(widening).toMatchObject({ reason: expect.stringContaining("widening the map is a design change") })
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

describe("preEdit: no Owns (a person at the keyboard)", () => {
  it.effect("a config edit gives Ask; other code is allowed", () =>
    Effect.gen(function*() {
      const decision = yield* decide(write("package.json", "{\"x\":1}\n"))
      expect(Decision.$is("Ask")(decision)).toBe(true)
      expect(decision).toMatchObject({ reason: "package.json (Config): config is part of the standard's gate." })
      expect(yield* decide(write("src/a/index.ts", "export const a = 2\n"))).toEqual(Decision.Allow())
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
