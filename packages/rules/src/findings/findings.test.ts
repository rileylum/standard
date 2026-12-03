import { describe, expect, it } from "@effect/vitest"
import { exitCode, render, ruleId } from "./index.ts"
import type { Finding } from "./index.ts"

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
