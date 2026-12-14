import { describe, expect, it } from "@effect/vitest"
import { render } from "./index.ts"

/** A rule check had until 0.6.0, which a project's baseline may still count. */
const removed = {
  rule: "fallow:high-cyclomatic-complexity",
  file: "src/billing/score.ts",
  allowed: 3,
  found: 0,
  ruleRemoved: true
} as const
const known = { rule: "oxlint:eslint/complexity", file: "src/billing/score.ts", allowed: 2, found: 1 }

describe("render: slack for a rule check no longer has", () => {
  it("human: the note says the rule no longer exists and what to delete, with no command; another rule's is as it was", () => {
    expect(render([], "human", { slack: [removed, known] })).toBe(
      "0 errors, 0 warnings\n\n" +
        "baseline allows 3 fallow:high-cyclomatic-complexity in src/billing/score.ts, but the rule no longer exists — " +
        "delete its entries from .standard/baseline.json\n" +
        "baseline allows 2 oxlint:eslint/complexity in src/billing/score.ts, found 1 — run check --save-baseline to tighten it\n"
    )
  })

  it("json: the pair has ruleRemoved; another rule's pair has the four keys it always had", () => {
    expect(render([], "json", { slack: [removed, known] })).toBe(`{
  "findings": [],
  "slack": [
    {
      "rule": "fallow:high-cyclomatic-complexity",
      "file": "src/billing/score.ts",
      "allowed": 3,
      "found": 0,
      "ruleRemoved": true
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
