import { describe, expect, it } from "@effect/vitest"
import { readFileSync } from "node:fs"
import { Effect } from "effect"
import { check, parse, workspaceFile } from "./index.ts"

/** standard:unreadable-workspace gives a fix for each reason, and its doc lists them in a table: the two say the same. */

const TYPESCRIPT = "7.0.2"
const root = Effect.runSync(parse("package.json", `{ "devDependencies": { "typescript": "${TYPESCRIPT}" } }\n`))

/** The fix of each finding on a pnpm-workspace.yaml with this text. */
const fixesOf = (text: string) =>
  check([root], { typescript: TYPESCRIPT, workspace: workspaceFile("pnpm-workspace.yaml", text) }).map((finding) => finding.fix)

/** So many lines, from the number of each. */
const linesOf = (count: number, line: (n: number) => string) => Array.from({ length: count }, (_, n) => line(n))

const LONG = `x: ${"a".repeat(1_000_000)}`
const DEEP = `x: ${"[".repeat(5000)}${"]".repeat(5000)}`
/** As deep in block lists: check parses it, since no flow list is open, and the parser runs out of stack. */
const DEEP_BLOCKS = `x:\n  ${"- ".repeat(5000)}1`
const ORDERED = ["x: !!omap", ...linesOf(10_001, (n) => `  - k${n}: v`)].join("\n")
const ALIASES = ["a: &a 1", "x:", ...linesOf(10_001, () => "  - *a")].join("\n")
/** 1 000 keys, merged into 501 mappings and from each into overrides:, so 1 002 000 keys brought in. */
const MERGED = [
  "b: &b",
  ...linesOf(1000, (n) => `  p${n}: 1.0.0`),
  ...linesOf(501, (n) => `w${n}: &w${n} {<<: *b}`),
  `overrides: {<<: [${linesOf(501, (n) => `*w${n}`).join(", ")}]}`
].join("\n")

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
      LONG,
      "a: &x\n  <<: *x",
      MERGED,
      ORDERED,
      DEEP,
      "? [overrides]\n: {}",
      "packages: apps/*",
      "packages: [5]"
    ].flatMap(fixesOf)
    expect(new Set(fixes).size).toBe(12)
    expect(documentedFixes().slice(0, -1)).toEqual(fixes)
  })

  it("a file past a limit isn't called invalid YAML: pnpm reads it, and check refuses it", () => {
    for (const text of [MERGED, ORDERED, ALIASES]) {
      expect(fixesOf(text)).toEqual([expect.stringMatching(/; pnpm reads the file, but check refuses it( as too costly to read)?\.$/u)])
    }
  })

  it("nor is one that is too long: pnpm reads longer files, and check refuses them", () => {
    expect(fixesOf(LONG)).toEqual([
      "Keep pnpm-workspace.yaml to 1 000 000 characters at most; pnpm reads longer files, but check refuses them as too costly to read."
    ])
  })

  it("a file nested too deep has one fix for both causes, too many lists open and no stack left; neither is called a cost", () => {
    const [fix, ...others] = fixesOf(DEEP)
    expect(others).toEqual([])
    expect(fixesOf(DEEP_BLOCKS)).toEqual([fix])
    expect(fix).toContain("a few hundred levels at most; they are nested deeper than check reads. It refuses more than 1 000 flow")
    expect(fix).toContain("open at once, and can run out of stack at fewer levels, depending on where it runs")
    expect(fix).toContain("about 1 650 to 2 250 levels depending on how they are written, and then runs out of stack too")
    expect(fix).toContain("(flow lists at about 1 650)")
    expect(fix).not.toContain("costly")
  })
})
