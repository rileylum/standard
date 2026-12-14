import { describe, expect, it } from "@effect/vitest"
import { render } from "./index.ts"

/** A rule check had until 0.6.0, which a project's baseline may still count. */
const removed = {
  rule: "fallow:high-cyclomatic-complexity",
  file: "src/billing/score.ts",
  allowed: 3,
  found: 0,
  unknownRule: true
} as const
const known = { rule: "oxlint:eslint/complexity", file: "src/billing/score.ts", allowed: 2, found: 1 }

describe("render: slack for a rule that isn't in this version of the standard", () => {
  it("human: the note says so and what to do, with no check command; another rule's is as it was", () => {
    expect(render([], "human", { slack: [removed, known] })).toBe(
      "0 errors, 0 warnings\n\n" +
        "baseline allows 3 fallow:high-cyclomatic-complexity in src/billing/score.ts, but the rule isn't in this version of " +
        "the standard. If a newer standard saved the baseline, run pnpm install; otherwise delete the rule's counts and adrs " +
        "entries from .standard/baseline.json, and its ADR file if nothing else cites it.\n" +
        "baseline allows 2 oxlint:eslint/complexity in src/billing/score.ts, found 1 — run check --save-baseline to tighten it\n"
    )
  })

  it("json: its pair has the four keys every pair has, and doesn't say so", () => {
    expect(render([], "json", { slack: [removed, known] })).toBe(`{
  "findings": [],
  "slack": [
    {
      "rule": "fallow:high-cyclomatic-complexity",
      "file": "src/billing/score.ts",
      "allowed": 3,
      "found": 0
    },
    {
      "rule": "oxlint:eslint/complexity",
      "file": "src/billing/score.ts",
      "allowed": 2,
      "found": 1
    }
  ]
}
`)
  })
})
