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

describe("render json", () => {
  it("is the findings array under findings", () => {
    expect(JSON.parse(render([restricted, warning], "json"))).toEqual({ findings: [restricted, warning] })
  })
})
