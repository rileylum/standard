import { describe, expect, it } from "@effect/vitest"
import { complexityList, exitCode, render, ruleId, withOxlint, worstFirst } from "./index.ts"
import type { Finding, FunctionComplexity } from "./index.ts"

// The worked example from design §3.
const restricted: Finding = {
  engine: "oxlint",
  rule: "eslint/no-restricted-properties",
  file: "src/billing/acl/stripe/client.ts",
  line: 14,
  col: 3,
  severity: "error",
  message: "process.env is read outside platform/.",
  fix: "read it through the Config service (platform/config) and inject it.",
  doc: "node_modules/@standard/rules/docs/rules/oxlint/eslint/no-restricted-properties.md",
  adr: "node_modules/@standard/rules/docs/adr/platform-boundary.md"
}

const warning: Finding = {
  engine: "effect",
  rule: "unstableApiUsage",
  file: "src/a.ts",
  line: 1,
  col: 1,
  severity: "warning",
  message: "unstable"
}

describe("ruleId", () => {
  it("joins engine and rule", () => {
    expect(ruleId(restricted)).toBe("oxlint:eslint/no-restricted-properties")
  })
})

describe("exitCode", () => {
  it("is 1 when an error is left", () => {
    expect(exitCode([warning, restricted])).toBe(1)
  })
  it("is 0 for warnings alone", () => {
    expect(exitCode([warning])).toBe(0)
  })
  it("is 0 for no findings", () => {
    expect(exitCode([])).toBe(0)
  })
})

describe("render human", () => {
  it("prints design §3's form: location, severity and id, then message, fix and where to read", () => {
    expect(render([restricted], "human")).toBe(
      [
        "src/billing/acl/stripe/client.ts:14:3  error  oxlint:eslint/no-restricted-properties",
        "  process.env is read outside platform/.",
        "  Fix: read it through the Config service (platform/config) and inject it.",
        "  See: node_modules/@standard/rules/docs/rules/oxlint/eslint/no-restricted-properties.md (ADR: node_modules/@standard/rules/docs/adr/platform-boundary.md)",
        "",
        "1 error, 0 warnings",
        ""
      ].join("\n")
    )
  })

  it("names only the file when a finding has no location, and indents every message line", () => {
    const pins: Finding = {
      engine: "standard",
      rule: "typescript-version",
      file: "package.json",
      severity: "error",
      message: "typescript is 7.0.1.\nThe standard pins 7.0.2."
    }
    expect(render([pins], "human")).toBe(
      "package.json  error  standard:typescript-version\n  typescript is 7.0.1.\n  The standard pins 7.0.2.\n\n1 error, 0 warnings\n"
    )
  })

  it("prints only the count when nothing is found", () => {
    expect(render([], "human")).toBe("0 errors, 0 warnings\n")
  })
})

/** The code points left in text that a terminal could act on: C0 controls but tab and newline, DEL and C1 controls. */
const controlsIn = (text: string): ReadonlyArray<number> =>
  Array.from(text, (char) => char.codePointAt(0) ?? 0).filter((code) =>
    (code < 0x20 && code !== 0x09 && code !== 0x0a) || (code >= 0x7f && code <= 0x9f)
  )

describe("render human: text from the project can't drive the terminal", () => {
  it(String.raw`control characters in a file name, message or fix print as \xNN; messages keep their newlines; json is as given`, () => {
    const hidden: Finding = {
      ...restricted,
      file: "src/billing/a\u001b[8mhiddenx.ts",
      message: "line one\r\nline \u009btwo",
      fix: "Rename\u0007 it."
    }
    const out = render([hidden], "human")
    expect(out).toContain("src/billing/a\\x1b[8mhiddenx.ts:14:3  error  oxlint:eslint/no-restricted-properties\n")
    expect(out).toContain("  line one\\x0d\n  line \\x9btwo\n")
    expect(out).toContain("  Fix: Rename\\x07 it.\n")
    expect(controlsIn(out)).toEqual([])
    expect(render([{ ...hidden, file: "src/a\nb.ts" }], "human")).toContain(String.raw`src/a\x0ab.ts:14:3`)
    expect(JSON.parse(render([hidden], "json")).findings[0].file).toBe("src/billing/a\u001b[8mhiddenx.ts")
  })

  it("a warning's summary line escapes its fix too", () => {
    const out = render([{ ...warning, fix: "Do\u001b[2Jit." }], "human")
    expect(out).toContain(String.raw`Fix: Do\x1b[2Jit.`)
    expect(out).not.toContain("\u001b")
  })
})

describe("render human: warnings (R14)", () => {
  const unstable = (file: string): Finding => ({ ...warning, file, fix: "Use a stable API, or record why in an ADR." })
  const alias: Finding = { ...warning, engine: "fallow", rule: "duplicate-export-alias", fix: "Keep one name." }

  it("lists errors in full and warnings as one line per rule, with a count and the fix", () => {
    expect(render([unstable("src/a.ts"), restricted, alias, unstable("src/b.ts")], "human")).toBe(
      [
        "src/billing/acl/stripe/client.ts:14:3  error  oxlint:eslint/no-restricted-properties",
        "  process.env is read outside platform/.",
        "  Fix: read it through the Config service (platform/config) and inject it.",
        "  See: node_modules/@standard/rules/docs/rules/oxlint/eslint/no-restricted-properties.md (ADR: node_modules/@standard/rules/docs/adr/platform-boundary.md)",
        "",
        "Warnings, by rule (--warnings lists each one):",
        "  2 warnings  effect:unstableApiUsage  Fix: Use a stable API, or record why in an ADR.",
        "  1 warning  fallow:duplicate-export-alias  Fix: Keep one name.",
        "",
        "1 error, 3 warnings",
        ""
      ].join("\n")
    )
  })

  it("with warnings: true, lists each warning in full, in the findings' order", () => {
    expect(render([warning, restricted], "human", { warnings: true })).toBe(
      [
        "src/a.ts:1:1  warning  effect:unstableApiUsage",
        "  unstable",
        "",
        "src/billing/acl/stripe/client.ts:14:3  error  oxlint:eslint/no-restricted-properties",
        "  process.env is read outside platform/.",
        "  Fix: read it through the Config service (platform/config) and inject it.",
        "  See: node_modules/@standard/rules/docs/rules/oxlint/eslint/no-restricted-properties.md (ADR: node_modules/@standard/rules/docs/adr/platform-boundary.md)",
        "",
        "1 error, 1 warning",
        ""
      ].join("\n")
    )
  })

  it("json always has every finding in full, whatever the option", () => {
    expect(JSON.parse(render([warning], "json"))).toEqual({ findings: [warning], slack: [] })
    expect(render([warning, restricted], "json", { warnings: false })).toBe(render([warning, restricted], "json"))
  })
})

describe("render json", () => {
  it("is the findings array under findings, and the baseline's slack under slack", () => {
    expect(JSON.parse(render([restricted, warning], "json"))).toEqual({ findings: [restricted, warning], slack: [] })
    expect(JSON.parse(render([], "json", { slack: [slackPair] }))).toEqual({ findings: [], slack: [slackPair] })
  })
})

const slackPair = { rule: "effect:globalErrorInEffectFailure", file: "src/billing/legacy.ts", allowed: 2, found: 1 }

describe("render human: baseline slack (R21)", () => {
  it("prints one note per pair after the summary", () => {
    expect(render([], "human", { slack: [slackPair, { ...slackPair, file: "src/b.ts", allowed: 1, found: 0 }] })).toBe(
      "0 errors, 0 warnings\n\n" +
        "baseline allows 2 effect:globalErrorInEffectFailure in src/billing/legacy.ts, found 1 — run check --save-baseline to tighten it\n" +
        "baseline allows 1 effect:globalErrorInEffectFailure in src/b.ts, found 0 — run check --save-baseline to tighten it\n"
    )
  })

  it("prints nothing more when there is none", () => {
    expect(render([], "human", { slack: [] })).toBe("0 errors, 0 warnings\n")
  })
})

const row = (fields: Partial<FunctionComplexity>): FunctionComplexity => ({
  file: "src/a.ts",
  name: "f",
  line: 1,
  col: 1,
  cognitive: 0,
  cyclomatic: 1,
  npath: 1,
  nesting: 0,
  lines: 1,
  params: 0,
  fileFanIn: 0,
  ...fields
})

const names = (functions: ReadonlyArray<FunctionComplexity>) => functions.map((one) => one.name)

describe("worstFirst", () => {
  const a = row({ name: "A", file: "b.ts", line: 1, cognitive: 3, cyclomatic: 2, lines: 5 })
  const b = row({ name: "B", file: "a.ts", line: 9, cognitive: 3, cyclomatic: 2, lines: 5 })
  const c = row({ name: "C", file: "a.ts", line: 1, cognitive: 3, cyclomatic: 4, lines: 2 })
  const d = row({ name: "D", file: "a.ts", line: 4, cognitive: 7, cyclomatic: 1, lines: 1 })

  it("sorts by cognitive, then cyclomatic, then position", () => {
    expect(names(worstFirst([a, b, c, d]))).toEqual(["D", "C", "B", "A"])
  })

  it("more lines come before fewer; then line and col, ascending", () => {
    const long = row({ name: "long", file: "z.ts", lines: 9 })
    const at = (line: number, col: number) => row({ name: `${line}:${col}`, line, col })
    expect(names(worstFirst([at(10, 1), at(2, 7), at(2, 3), long]))).toEqual(["long", "2:3", "2:7", "10:1"])
  })

  it("a null cyclomatic comes after every number in its cognitive tier, and before the next tier", () => {
    const unmeasured = row({ name: "unmeasured", cognitive: 3, cyclomatic: null, npath: null, lines: 90 })
    const shorter = row({ name: "shorter", cognitive: 3, cyclomatic: null, npath: null, lines: 80 })
    const simplest = row({ name: "simplest", cognitive: 3, cyclomatic: 1, lines: 1 })
    const milder = row({ name: "milder", cognitive: 2, cyclomatic: 9 })
    expect(names(worstFirst([milder, shorter, unmeasured, simplest]))).toEqual(["simplest", "unmeasured", "shorter", "milder"])
  })

  it("with files, keeps only the functions in them; no files keep nothing", () => {
    expect(names(worstFirst([a, b, c, d], ["b.ts"]))).toEqual(["A"])
    expect(worstFirst([a, b, c, d], [])).toEqual([])
  })

  it("leaves the list it was given as it was", () => {
    const given = [a, d]
    worstFirst(given)
    expect(names(given)).toEqual(["A", "D"])
  })
})

/** Where a function starts, as both engines give it. */
const at = (file: string, line: number, col: number) => ({ file, line, col })

/** A function as fallow lists it: everything but oxlint's two numbers, with fallow's own name for it. */
const listed = (name: string, place: ReturnType<typeof at>) => ({
  ...place,
  name,
  cognitive: 4,
  nesting: 1,
  lines: 9,
  params: 2,
  fileFanIn: 3
})

describe("withOxlint", () => {
  const both = at("src/a.ts", 3, 14)
  const unreported = at("src/a.ts", 20, 1)
  const withoutNpath = at("src/b.ts", 3, 14)
  const initializer = at("src/b.ts", 8, 10)
  const reading = withOxlint(
    [listed("<arrow>", both), listed("unreported", unreported), listed("withoutNpath", withoutNpath)],
    [
      { ...withoutNpath, name: null, cyclomatic: 2, npath: null },
      { ...initializer, name: null, cyclomatic: 1, npath: null },
      { ...both, name: "f › .map callback", cyclomatic: 5, npath: 8 }
    ]
  )

  it("a function both engines place at the same file, line and column gets oxlint's numbers, and its name in place of fallow's", () => {
    expect(reading.functions[0]).toEqual({ ...listed("f › .map callback", both), cyclomatic: 5, npath: 8 })
  })

  it("one that only fallow lists stays, with null for both and fallow's name; so does the name of one without an npath", () => {
    expect(reading.functions.slice(1)).toEqual([
      { ...listed("unreported", unreported), cyclomatic: null, npath: null },
      { ...listed("withoutNpath", withoutNpath), cyclomatic: 2, npath: null }
    ])
  })

  it("with nothing from oxlint, every function keeps fallow's name", () => {
    const given = [listed("<arrow>", both), listed("<anonymous>", unreported), listed("withoutNpath", withoutNpath)]
    const functions = given.map((one) => ({ ...one, cyclomatic: null, npath: null }))
    expect(withOxlint(given, [])).toEqual({ functions, oxlintOnly: [] })
  })

  it("one that only oxlint reports isn't in the list, but is kept to be counted", () => {
    expect(reading.oxlintOnly).toEqual([{ ...initializer, name: null, cyclomatic: 1, npath: null }])
  })

  it("the same line and column in another file, or the next column, is another function", () => {
    const near = [at("src/b.ts", 3, 14), at("src/a.ts", 3, 15), at("src/a.ts", 4, 14)]
    const { functions, oxlintOnly } = withOxlint(
      [listed("f", both)],
      near.map((place) => ({ ...place, name: "g", cyclomatic: 5, npath: 8 }))
    )
    expect(functions).toEqual([{ ...listed("f", both), cyclomatic: null, npath: null }])
    expect(oxlintOnly).toHaveLength(3)
  })

  it("the list says how many only fallow has, only oxlint has, and have no npath; with files, how many of theirs", () => {
    expect(complexityList(reading).unmatched).toEqual({ fallowOnly: 1, oxlintOnly: 1, npathMissing: 1 })
    const ofA = complexityList(reading, ["src/a.ts"])
    expect(names(ofA.complexity)).toEqual(["f › .map callback", "unreported"])
    expect(ofA.unmatched).toEqual({ fallowOnly: 1, oxlintOnly: 0, npathMissing: 0 })
    expect(complexityList(reading, ["src/b.ts"]).unmatched).toEqual({ fallowOnly: 0, oxlintOnly: 1, npathMissing: 1 })
    expect(complexityList(reading, [])).toEqual({ complexity: [], unmatched: { fallowOnly: 0, oxlintOnly: 0, npathMissing: 0 } })
  })

  it("when oxlint's numbers couldn't be read, the counts are null, beside the reason: nothing was matched", () => {
    const unread = { ...withOxlint([listed("f", both)], []), oxlintUnavailable: "oxlint exited 101: panic" }
    expect(complexityList(unread)).toEqual({
      complexity: [{ ...listed("f", both), cyclomatic: null, npath: null }],
      unmatched: null,
      oxlintUnavailable: "oxlint exited 101: panic"
    })
  })
})

const flow = row({
  file: "src/flow.ts",
  name: "flow",
  line: 158,
  col: 18,
  cognitive: 15,
  cyclomatic: 11,
  npath: 96,
  nesting: 2,
  lines: 20,
  params: 1,
  fileFanIn: 4
})

/** The keys of a json output, in the order it prints them. */
const keysOf = (json: string): ReadonlyArray<string> => Object.keys(JSON.parse(json))

describe("render: complexity, human", () => {
  it("human: the ten first functions in the order given, after the slack notes, and how many there are in all", () => {
    const twelve = [flow, ...Array.from({ length: 11 }, (_, index) => row({ name: `f${index + 2}`, line: index + 2 }))]
    expect(render([], "human", { slack: [slackPair], complexity: twelve })).toBe(
      [
        "0 errors, 0 warnings",
        "",
        "baseline allows 2 effect:globalErrorInEffectFailure in src/billing/legacy.ts, found 1 — run check --save-baseline to tighten it",
        "",
        "Most complex functions (advice, not a gate; --format json lists all 12; see node_modules/@standard/rules/docs/complexity.md):",
        "  src/flow.ts:158 flow — cognitive 15, cyclomatic 11, npath 96, nesting 2, 20 lines, file fan-in 4",
        "  src/a.ts:2 f2 — cognitive 0, cyclomatic 1, npath 1, nesting 0, 1 lines, file fan-in 0",
        "  src/a.ts:3 f3 — cognitive 0, cyclomatic 1, npath 1, nesting 0, 1 lines, file fan-in 0",
        "  src/a.ts:4 f4 — cognitive 0, cyclomatic 1, npath 1, nesting 0, 1 lines, file fan-in 0",
        "  src/a.ts:5 f5 — cognitive 0, cyclomatic 1, npath 1, nesting 0, 1 lines, file fan-in 0",
        "  src/a.ts:6 f6 — cognitive 0, cyclomatic 1, npath 1, nesting 0, 1 lines, file fan-in 0",
        "  src/a.ts:7 f7 — cognitive 0, cyclomatic 1, npath 1, nesting 0, 1 lines, file fan-in 0",
        "  src/a.ts:8 f8 — cognitive 0, cyclomatic 1, npath 1, nesting 0, 1 lines, file fan-in 0",
        "  src/a.ts:9 f9 — cognitive 0, cyclomatic 1, npath 1, nesting 0, 1 lines, file fan-in 0",
        "  src/a.ts:10 f10 — cognitive 0, cyclomatic 1, npath 1, nesting 0, 1 lines, file fan-in 0",
        ""
      ].join("\n")
    )
  })

  it("human: a number that wasn't measured says so", () => {
    const unmeasured = row({ name: "f", cyclomatic: null, npath: null, fileFanIn: null })
    expect(render([], "human", { complexity: [unmeasured] })).toContain(
      "  src/a.ts:1 f — cognitive 0, cyclomatic not measured, npath not measured, nesting 0, 1 lines, file fan-in not measured\n"
    )
  })

  it("human: one line after the functions says how many the engines didn't match, and nothing when they all did", () => {
    const unmatched = { fallowOnly: 2, oxlintOnly: 9, npathMissing: 1 }
    const listOf = (counts: typeof unmatched) => render([], "human", { complexity: [row({})], unmatched: counts }).split("\n").slice(3)
    expect(listOf(unmatched)).toEqual([
      "  src/a.ts:1 f — cognitive 0, cyclomatic 1, npath 1, nesting 0, 1 lines, file fan-in 0",
      "Functions fallow and oxlint didn't match: 2 only in fallow, listed without cyclomatic and npath; 9 only in oxlint, " +
      "not listed; 1 listed without npath.",
      ""
    ])
    expect(listOf({ fallowOnly: 0, oxlintOnly: 9, npathMissing: 0 })[1]).toBe(
      "Functions fallow and oxlint didn't match: 9 only in oxlint, not listed."
    )
    expect(listOf({ fallowOnly: 0, oxlintOnly: 0, npathMissing: 0 }).slice(1)).toEqual([""])
  })

  it("human: an empty list still says what only oxlint reports", () => {
    expect(render([], "human", { complexity: [], unmatched: { fallowOnly: 0, oxlintOnly: 3, npathMissing: 0 } })).toBe(
      "0 errors, 0 warnings\n\nNo functions to measure.\nFunctions fallow and oxlint didn't match: 3 only in oxlint, not listed.\n"
    )
  })

  it("human: an empty list says so", () => {
    expect(render([], "human", { complexity: [] })).toBe("0 errors, 0 warnings\n\nNo functions to measure.\n")
  })

  it("human: under --affected, an empty list says it's the changed files that have none", () => {
    expect(render([], "human", { complexity: [], affected: true })).toBe(
      "0 errors, 0 warnings\n\nNo functions in the changed files.\n"
    )
  })
})

describe("render: complexity, json", () => {
  it("a list that couldn't be read: json gives the reason in its place, human output nothing", () => {
    const options = { complexityUnavailable: "fallow health exited 2: no config" }
    expect(render([], "json", options)).toBe(
      "{\n  \"findings\": [],\n  \"slack\": [],\n  \"complexityUnavailable\": \"fallow health exited 2: no config\"\n}\n"
    )
    expect(render([], "human", options)).toBe("0 errors, 0 warnings\n")
  })

  it(String.raw`human: control characters in a file or function name print as \xNN; json has the name as given`, () => {
    const complexity = [row({ file: "src/a\u001b[2J.ts", name: "f\u0007\n" })]
    const out = render([], "human", { complexity })
    expect(out).toContain(String.raw`  src/a\x1b[2J.ts:1 f\x07\x0a — cognitive 0`)
    expect(controlsIn(out)).toEqual([])
    expect(JSON.parse(render([], "json", { complexity })).complexity).toEqual(complexity)
  })

  it("json: every function, in the order given, under complexity after slack", () => {
    expect(render([], "json", { complexity: [flow] })).toBe(
      `{
  "findings": [],
  "slack": [],
  "complexity": [
    {
      "file": "src/flow.ts",
      "name": "flow",
      "line": 158,
      "col": 18,
      "cognitive": 15,
      "cyclomatic": 11,
      "npath": 96,
      "nesting": 2,
      "lines": 20,
      "params": 1,
      "fileFanIn": 4
    }
  ]
}
`
    )
    const twelve = Array.from({ length: 12 }, (_, index) => row({ line: 12 - index }))
    expect(JSON.parse(render([], "json", { complexity: twelve })).complexity).toEqual(twelve)
    expect(JSON.parse(render([], "json", { complexity: [] }))).toEqual({ findings: [], slack: [], complexity: [] })
  })

  it("json: the counts of what didn't match, after the functions; null when oxlint's numbers are missing, then why", () => {
    const unmeasured = row({ cyclomatic: null, npath: null, fileFanIn: null })
    const matched = render([], "json", { complexity: [unmeasured], unmatched: { fallowOnly: 1, oxlintOnly: 9, npathMissing: 0 } })
    expect(keysOf(matched)).toEqual(["findings", "slack", "complexity", "unmatched"])
    expect(JSON.parse(matched)).toEqual({
      findings: [],
      slack: [],
      complexity: [unmeasured],
      unmatched: { fallowOnly: 1, oxlintOnly: 9, npathMissing: 0 }
    })
    const missing = { unmatched: null, oxlintUnavailable: "oxlint exited 101: panic" }
    const unread = render([], "json", { complexity: [unmeasured], ...missing })
    expect(keysOf(unread)).toEqual(["findings", "slack", "complexity", "unmatched", "oxlintUnavailable"])
    expect(JSON.parse(unread)).toMatchObject(missing)
  })

  it("json: no complexity key unless it's given", () => {
    expect(render([], "json")).toBe("{\n  \"findings\": [],\n  \"slack\": []\n}\n")
  })
})
