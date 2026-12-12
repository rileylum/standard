import { describe, expect, it } from "@effect/vitest"
import { readFileSync } from "node:fs"
import { Effect } from "effect"
import { check, parse } from "./index.ts"

/** standard:unreadable-workspace gives a fix for each reason, and its doc lists them in a table: the two say the same. */

const TYPESCRIPT = "7.0.2"
const root = Effect.runSync(parse("package.json", `{ "devDependencies": { "typescript": "${TYPESCRIPT}" } }\n`))

/** The fix of each finding on a pnpm-workspace.yaml with this text. */
const fixesOf = (text: string) =>
  check([root], { typescript: TYPESCRIPT, workspace: { file: "pnpm-workspace.yaml", text } }).map((finding) => finding.fix)

/** The last column of the doc's table, without its code formatting. */
const documentedFixes = (): ReadonlyArray<string> => {
  const doc = readFileSync(new URL("../../docs/rules/standard/unreadable-workspace.md", import.meta.url), "utf8")
  const rows = doc.split("\n").filter((line) => line.startsWith("| ")).slice(2)
  return rows.map((row) => row.split(" | ").at(-1)?.replace(/ \|$/u, "").replaceAll("`", "") ?? "")
}

describe("standard:unreadable-workspace's fixes", () => {
  it("the rule's doc lists each reason's fix word for word, then the warning's", () => {
    const fixes = [
      "packages: [",
      "- apps/*",
      "packages: []\n---\noverrides: {}",
      "overrides: {}\noverrides: {}",
      "a: &x\n  <<: *x",
      "? [overrides]\n: {}",
      "packages: apps/*",
      "packages: [5]"
    ].flatMap(fixesOf)
    expect(new Set(fixes).size).toBe(8)
    expect(documentedFixes().slice(0, -1)).toEqual(fixes)
  })
})
