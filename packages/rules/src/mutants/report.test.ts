import { describe, expect, it } from "@effect/vitest"
import { render } from "./index.ts"
import type { MutantResult, Report } from "./index.ts"
import { BASE, HEAD } from "./testing/index.ts"

/** How a report is printed. The first case is the example of the design's section 3. */

const mutant = (status: MutantResult["status"], more: Partial<MutantResult> = {}): MutantResult => ({
  id: "93c1f2a04b7d2e61",
  file: "packages/rules/src/guard/testing/index.ts",
  line: 144,
  column: 9,
  operator: "relational-operator",
  edit: "=== → !==",
  status,
  statusReason: null,
  durationMs: 2140,
  ...more
})

type NewTest = Report["newTests"][number]

const newTest = (name: string, more: Partial<NewTest> = {}): NewTest => ({
  id: `src/a.test.ts::${name}`,
  file: "src/a.test.ts",
  runs: 10,
  failures: 0,
  incomplete: 0,
  namedAsKiller: true,
  ...more
})

const REPORT: Report = {
  schemaVersion: 1,
  base: BASE,
  head: HEAD,
  engine: { name: "fallow", version: "3.52.0" },
  sampled: { mutants: 1473, run: 60, notRun: 0, leftOut: 0, max: 60 },
  summary: { killed: 56, survived: 4, timeout: 0, error: 0, noCoverage: 41, pruned: 14 },
  mutants: [],
  newTests: [],
  newTestsUnavailableFiles: [],
  notRun: { uncommitted: [], skipped: [] },
  warnings: []
}

const linesOf = (more: Partial<Report>, said: Parameters<typeof render>[2] = { project: "unit", changedSource: true }) =>
  render({ ...REPORT, ...more }, "human", said).split("\n")

describe("render, human", () => {
  it("the design's example: totals, a line per survivor, the new tests, and a note per warning", () => {
    const idle = newTest("idle", { namedAsKiller: false })
    expect(linesOf({
      mutants: [mutant("killed", { killedBy: "src/a.test.ts::adds" }), mutant("survived")],
      newTests: [...Array.from({ length: 31 }, (_, at) => newTest(`t${at}`)), idle],
      warnings: ["the tests changed git state in the scratch clone (ref refs/tags/v1 added): kills after it may be false"]
    })).toEqual([
      "mutants, f2b5942 → 1efa5b1: 60 of 1473 run (fallow 3.52.0, project unit)",
      "  killed 56 · survived 4 · timeout 0 · error 0 · no coverage 41 · pruned 14",
      "survived  packages/rules/src/guard/testing/index.ts:144:9  relational-operator  === → !==",
      "new tests: 32 · never named as a killer 1 (sample: 60 of 1473) · failed in some of 10 runs 0",
      "note: the tests changed git state in the scratch clone (ref refs/tags/v1 added): kills after it may be false",
      "survived: every test that runs the mutant's line passed with the mutant in it.",
      ""
    ])
  })

  it("survivors, then timeouts and errors with their reasons, then one line per file no test runs", () => {
    expect(linesOf({
      sampled: { mutants: 5, run: 3, notRun: 0, leftOut: 0, max: 60 },
      summary: { killed: 0, survived: 1, timeout: 1, error: 1, noCoverage: 2, pruned: 0 },
      mutants: [
        mutant("error", { statusReason: "runtime_error: the companion reported a runtime error" }),
        mutant("timeout"),
        mutant("survived"),
        mutant("noCoverage", { file: "src/b.ts", statusReason: "no test runs this line" }),
        mutant("noCoverage", { file: "src/b.ts", statusReason: "no test runs this line" })
      ]
    }).slice(2, -1)).toEqual([
      "survived  packages/rules/src/guard/testing/index.ts:144:9  relational-operator  === → !==",
      "timeout   packages/rules/src/guard/testing/index.ts:144:9  relational-operator  === → !==",
      "error     packages/rules/src/guard/testing/index.ts:144:9  relational-operator  === → !==  (runtime_error: the companion reported a runtime error)",
      "no coverage  src/b.ts  no test in project unit runs these lines  (2 mutants)",
      "new tests: 0 · never named as a killer 0 · failed in some of 10 runs 0",
      "survived: every test that runs the mutant's line passed with the mutant in it."
    ])
  })

  it("R2-Fix 13: when every mutant ran, the new tests never named are listed by name, ten at most", () => {
    const idle = Array.from({ length: 12 }, (_, at) => newTest(`idle${at}`, { namedAsKiller: false }))
    const lines = linesOf({ sampled: { mutants: 3, run: 1, notRun: 0, leftOut: 0, max: 0 }, summary: { ...REPORT.summary, noCoverage: 1, pruned: 1 }, newTests: idle })
    expect(lines.filter((line) => line.startsWith("new tests:") || line.startsWith("  "))).toEqual([
      "  killed 56 · survived 4 · timeout 0 · error 0 · no coverage 1 · pruned 1",
      "new tests: 12 · never named as a killer 12 · failed in some of 10 runs 0",
      ...idle.slice(0, 10).map(({ id }) => `  never named as a killer  ${id}`),
      "  and 2 more never named as a killer (--format json lists them)"
    ])
  })

  it("review v4-3 d: a branch that only adds tests has no mutants to kill, and no new test is listed as never named", () => {
    const empty = { sampled: { mutants: 0, run: 0, notRun: 0, leftOut: 0, max: 60 }, summary: { killed: 0, survived: 0, timeout: 0, error: 0, noCoverage: 0, pruned: 0 } }
    const lines = linesOf({ ...empty, newTests: [newTest("is big", { namedAsKiller: false })] }, { project: "unit", changedSource: false })
    expect(lines.filter((line) => line.startsWith("new tests:") || line.includes("never named"))).toEqual([
      "new tests: 1 · no mutants to kill · failed in some of 10 runs 0"
    ])
  })

  it("new tests that failed or didn't run every time, and files left out, each get a line", () => {
    const lines = linesOf({
      newTests: [newTest("flaky", { failures: 2 }), newTest("short", { runs: 9, incomplete: 1 })],
      newTestsUnavailableFiles: [
        { file: "src/b.test.ts", at: "head", reason: "src/b.test.ts::fails fails" },
        { file: "src/c.test.ts", at: "base", reason: "doesn't load: SyntaxError: x" }
      ]
    })
    expect(lines.filter((line) => line.startsWith("new tests:") || line.startsWith("  ") && !line.includes("·"))).toEqual([
      "new tests: 2 · never named as a killer 0 (sample: 60 of 1473) · failed in some of 10 runs 1",
      "  failed in 2 of 10 runs  src/a.test.ts::flaky",
      "  ran in 9 of 10 runs, 1 gave no result  src/a.test.ts::short",
      "  left out, at HEAD: src/b.test.ts src/b.test.ts::fails fails",
      "  left out, at the merge-base: src/c.test.ts doesn't load: SyntaxError: x"
    ])
  })

})

describe("render, human: what else it says", () => {
  it("new tests that couldn't be told say why", () => {
    expect(linesOf({ newTestsUnavailable: "f2b5942 has no pnpm-lock.yaml" })).toContain("new tests: not measured (f2b5942 has no pnpm-lock.yaml)")
  })

  it("R2-Fix 12: no changed source line, changed lines with no mutant, and no commits each say so", () => {
    const empty = { sampled: { mutants: 0, run: 0, notRun: 0, leftOut: 0, max: 60 }, summary: { killed: 0, survived: 0, timeout: 0, error: 0, noCoverage: 0, pruned: 0 } }
    expect(linesOf(empty, { changedSource: false })[2]).toBe("no changed source lines to mutate")
    expect(linesOf(empty, { changedSource: true })[2]).toBe("the changed source lines gave no mutants")
    expect(linesOf({ ...empty, head: BASE }, { changedSource: false })[2]).toBe("no commits since f2b5942: HEAD is the merge-base")
  })

  it("fallow's score gate, skipped files and uncommitted changes are said once each; a fallow that didn't run is named", () => {
    const lines = linesOf(
      { notRun: { uncommitted: ["src/x.ts"], skipped: [{ file: "src/big.ts", reason: "too-large" }] }, engine: { name: "fallow", version: null } },
      { changedSource: true, scoreGateFailed: true, fallowFailed: true }
    )
    expect(lines[0]).toBe("mutants, f2b5942 → 1efa5b1: 60 of 1473 run (fallow didn't run)")
    expect(lines).toContain("fallow's score gate failed (a minimum score in the committed fallow config); mutants only reports it")
    expect(lines).toContain("not mutated, fallow skipped it: src/big.ts (too-large)")
    expect(lines).toContain("uncommitted changes, not mutated: src/x.ts")
  })

  it("review v4-1 Fix 10: a branch that gave fallow nothing to run says so, not that fallow didn't run", () => {
    const nothing = { engine: { name: "fallow", version: null }, sampled: { mutants: 0, run: 0, notRun: 0, leftOut: 0, max: 60 } } as const
    expect(linesOf(nothing, { changedSource: false })[0]).toBe("mutants, f2b5942 → 1efa5b1: 0 of 0 run (nothing for fallow to run)")
  })

  it("review v4-1 Fix 11: without --vitest-project, the heading says every vitest project ran", () => {
    expect(linesOf({}, { changedSource: true })[0]).toBe("mutants, f2b5942 → 1efa5b1: 60 of 1473 run (fallow 3.52.0, every vitest project)")
  })

  it("review v4-1 Fix 1: the mutants left out by a limit, and those fallow's time cap stopped, get one line", () => {
    const line = (sampled: Report["sampled"]) => linesOf({ sampled })[2]
    expect(line({ mutants: 1668, run: 5, notRun: 0, leftOut: 1520, max: 5 })).toBe("  not run: 1520 left out (--max 5, or the committed per-line limit)")
    expect(line({ mutants: 30, run: 5, notRun: 3, leftOut: 2, max: 0 })).toBe(
      "  not run: 2 left out (the committed per-line limit) · 3 stopped by fallow's time cap"
    )
    expect(linesOf({})[2]).not.toMatch(/^ {2}not run/u)
  })

  it("review v4-2 Fix 12: without --vitest-project, a file no test runs says no test; with one, no test in that project", () => {
    const uncovered = { mutants: [mutant("noCoverage", { file: "src/b.ts", statusReason: "no test runs this line" })] }
    expect(linesOf(uncovered, { changedSource: true })).toContain("no coverage  src/b.ts  no test runs these lines  (1 mutant)")
    expect(linesOf(uncovered, { project: "unit", changedSource: true })).toContain("no coverage  src/b.ts  no test in project unit runs these lines  (1 mutant)")
  })

  it("review v4-2 Fix 10: when fallow didn't run, it doesn't say the changed lines gave no mutants", () => {
    const empty = {
      engine: { name: "fallow", version: null },
      sampled: { mutants: 0, run: 0, notRun: 0, leftOut: 0, max: 60 },
      summary: { killed: 0, survived: 0, timeout: 0, error: 0, noCoverage: 0, pruned: 0 }
    } as const
    expect(linesOf(empty, { changedSource: true, fallowFailed: true })).not.toContain("the changed source lines gave no mutants")
  })

  it("text from the project is printed safe: a newline or an escape in a path or an edit can't break a line", () => {
    const lines = linesOf({ mutants: [mutant("survived", { file: "src/a\nb.ts", edit: "\u001b[31m\"x\" → \"\"" })] })
    expect(lines[2]).toBe(String.raw`survived  src/a\x0ab.ts:144:9  relational-operator  "x" → ""`)
  })
})

describe("render, json", () => {
  it("is the report as it is, schemaVersion 1, with a final newline", () => {
    const text = render(REPORT, "json")
    expect(text.endsWith("}\n")).toBe(true)
    expect(JSON.parse(text)).toEqual(REPORT)
  })
})
