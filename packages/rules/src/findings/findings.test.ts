import { describe, expect, it } from "@effect/vitest"
import { exitCode, render, ruleId, worstFirst } from "./index.ts"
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
  nesting: 0,
  lines: 1,
  params: 0,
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

describe("render: complexity", () => {
  const flow = row({ file: "src/flow.ts", name: "flow", line: 158, col: 18, cognitive: 15, cyclomatic: 11, nesting: 2, lines: 20, params: 1 })

  it("human: the ten first functions in the order given, after the slack notes, and how many there are in all", () => {
    const twelve = [flow, ...Array.from({ length: 11 }, (_, index) => row({ name: `f${index + 2}`, line: index + 2 }))]
    expect(render([], "human", { slack: [slackPair], complexity: twelve })).toBe(
      [
        "0 errors, 0 warnings",
        "",
        "baseline allows 2 effect:globalErrorInEffectFailure in src/billing/legacy.ts, found 1 — run check --save-baseline to tighten it",
        "",
        "Most complex functions (advice, not a gate; --format json lists all 12; see node_modules/@standard/rules/docs/complexity.md):",
        "  src/flow.ts:158 flow — cognitive 15, cyclomatic 11, nesting 2, 20 lines",
        "  src/a.ts:2 f2 — cognitive 0, cyclomatic 1, nesting 0, 1 lines",
        "  src/a.ts:3 f3 — cognitive 0, cyclomatic 1, nesting 0, 1 lines",
        "  src/a.ts:4 f4 — cognitive 0, cyclomatic 1, nesting 0, 1 lines",
        "  src/a.ts:5 f5 — cognitive 0, cyclomatic 1, nesting 0, 1 lines",
        "  src/a.ts:6 f6 — cognitive 0, cyclomatic 1, nesting 0, 1 lines",
        "  src/a.ts:7 f7 — cognitive 0, cyclomatic 1, nesting 0, 1 lines",
        "  src/a.ts:8 f8 — cognitive 0, cyclomatic 1, nesting 0, 1 lines",
        "  src/a.ts:9 f9 — cognitive 0, cyclomatic 1, nesting 0, 1 lines",
        "  src/a.ts:10 f10 — cognitive 0, cyclomatic 1, nesting 0, 1 lines",
        ""
      ].join("\n")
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

  it("a list that couldn't be read: json gives the reason in its place, human output nothing", () => {
    const options = { complexityUnavailable: "fallow health exited 2: no config" }
    expect(render([], "json", options)).toBe(
      "{\n  \"findings\": [],\n  \"slack\": [],\n  \"complexityUnavailable\": \"fallow health exited 2: no config\"\n}\n"
    )
    expect(render([], "human", options)).toBe("0 errors, 0 warnings\n")
  })

  it(String.raw`human: control characters in a file or function name print as \xNN`, () => {
    const out = render([], "human", { complexity: [row({ file: "src/a\u001b[2J.ts", name: "f\u0007\n" })] })
    expect(out).toContain(String.raw`  src/a\x1b[2J.ts:1 f\x07\x0a — cognitive 0`)
    expect(controlsIn(out)).toEqual([])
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
      "nesting": 2,
      "lines": 20,
      "params": 1
    }
  ]
}
`
    )
    const twelve = Array.from({ length: 12 }, (_, index) => row({ line: 12 - index }))
    expect(JSON.parse(render([], "json", { complexity: twelve })).complexity).toEqual(twelve)
    expect(JSON.parse(render([], "json", { complexity: [] }))).toEqual({ findings: [], slack: [], complexity: [] })
  })

  it("json: no complexity key unless it's given", () => {
    expect(render([], "json")).toBe("{\n  \"findings\": [],\n  \"slack\": []\n}\n")
  })
})
