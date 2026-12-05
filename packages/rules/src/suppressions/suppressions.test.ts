import { describe, expect, it } from "@effect/vitest"
import { readFileSync } from "node:fs"
import { Effect, Layer } from "effect"
import { filesLayer, gitLayer } from "../platform/testing/index.ts"
import { ignoredFiles, scan, scanText, unsupportedFiles } from "./index.ts"

// Marker text is built by concatenation, so the repo's own scan never finds a marker in this file.
const OXLINT = "oxlint-" + "disable"
const ESLINT = "eslint-" + "disable"
const FALLOW = "fallow-" + "ignore"
const EXPECTED_UNUSED = "@expected-" + "unused"
const TS_IGNORE = "@ts-" + "ignore"
const TS_EXPECT_ERROR = "@ts-" + "expect-error"
const TS_NOCHECK = "@ts-" + "nocheck"
const EFFECT = "@effect-" + "diagnostics"

const ROOT = "/repo"

/** One file per marker, each with the marker's comment on line 2. */
const perMarker = {
  "src/oxlint.ts": `const a = 1\n// ${OXLINT}-next-line no-console\nconsole.log(a)\n`,
  "src/eslint.ts": `const a = 1\n/* ${ESLINT} */\nexport { a }\n`,
  "src/eslint-line.js": `const a = 1\nconsole.log(a) // ${ESLINT}-line no-console\n`,
  "src/fallow.ts": `export const a = 1\n// ${FALLOW}-next-line unused-export\nexport const b = 2\n`,
  "src/expected.ts": `export const a = 1\n/** ${EXPECTED_UNUSED} */\nexport const b = 2\n`,
  "src/ignore.ts": `export const a = 1\n// ${TS_IGNORE}\nexport const b: number = "x"\n`,
  "src/expect.tsx": `export const a = 1\n// ${TS_EXPECT_ERROR} -- reason\nexport const b: number = "x"\n`,
  "src/nocheck.mts": `\n// ${TS_NOCHECK}\nexport const a = 1\n`,
  "src/effect.cts": `export const a = 1\n// ${EFFECT} floatingEffect:off\nexport const b = 2\n`,
  "src/effect-next.mjs": `export const a = 1\n// ${EFFECT}-next-line floatingEffect:off\nexport const b = 2\n`,
  "src/jsx.jsx": `export const a = 1\n    /* ${OXLINT} */\n`,
  "src/common.cjs": `exports.a = 1\n// ${ESLINT}-next-line\nexports.b = 2\n`
} satisfies Readonly<Record<string, string>>

const layer = (files: Readonly<Record<string, string>>, untracked: ReadonlyArray<string> = []) =>
  Layer.mergeAll(
    gitLayer({
      tracked: () => Effect.succeed(Object.keys(files).filter((file) => !untracked.includes(file))),
      untracked: () => Effect.succeed(untracked)
    }),
    filesLayer(Object.fromEntries(Object.entries(files).map(([file, text]) => [`${ROOT}/${file}`, text])))
  )

describe("suppressions.scan", () => {
  it.effect("one file per marker gives one finding each, at the right line", () =>
    Effect.gen(function*() {
      const findings = yield* scan(ROOT).pipe(Effect.provide(layer(perMarker, ["src/common.cjs"])))
      expect(findings.map((finding) => [finding.file, finding.line])).toEqual(
        Object.keys(perMarker).sort().map((file) => [file, 2])
      )
      for (const finding of findings) {
        expect(finding).toMatchObject({ engine: "standard", rule: "inline-suppression", severity: "error" })
        expect(finding.fix).toContain("baseline")
        // The baseline command it teaches names the ADR, which --rule requires.
        expect(finding.fix).toContain("check --save-baseline --rule <id> --adr docs/adr/<name>.md")
      }
    }))

  it.effect("the column is the marker's, and the message names it with its suffix", () =>
    Effect.gen(function*() {
      const findings = yield* scan(ROOT).pipe(
        Effect.provide(layer({ "src/eslint-line.js": perMarker["src/eslint-line.js"] }))
      )
      expect(findings).toHaveLength(1)
      expect(findings[0]?.col).toBe(19)
      expect(findings[0]?.message).toContain(`${ESLINT}-line`)
    }))

  it.effect("only JS and TS files are scanned, and files git lists but that are gone are skipped", () =>
    Effect.gen(function*() {
      const files = { "README.md": `<!-- ${ESLINT} -->\n`, "notes.json": `{"a": "// ${TS_IGNORE}"}\n` }
      const scanned = layer(files)
      const withGone = Layer.mergeAll(
        gitLayer({ tracked: () => Effect.succeed(["src/gone.ts"]), untracked: () => Effect.succeed([]) }),
        filesLayer({})
      )
      expect(yield* scan(ROOT).pipe(Effect.provide(scanned))).toEqual([])
      expect(yield* scan(ROOT).pipe(Effect.provide(withGone))).toEqual([])
    }))
})

describe("suppressions.scanText", () => {
  it("the marker words inside a string literal give none", () => {
    const source = [
      `const a = "// ${OXLINT}"`,
      `const b = '/* ${TS_IGNORE} */'`,
      "const c = `// " + TS_EXPECT_ERROR + "`",
      "const d = `${a} // " + EFFECT + " ${b}`",
      `const e = /\\/\\/ ${FALLOW}/`,
      `const f = [a, b].join("/") // plain comment`,
      `const g = 4 / 2 / 1 // another plain comment`
    ].join("\n")
    expect(scanText("src/a.ts", source)).toEqual([])
  })

  it("a comment after a template literal with nested braces is still found", () => {
    const source = "const a = `${{ x: 1 }.x}`\n// " + TS_IGNORE + "\nconst b = 1\n"
    expect(scanText("src/a.ts", source).map((finding) => finding.line)).toEqual([2])
  })

  it("a marker glued into a longer word is not a marker", () => {
    expect(scanText("src/a.ts", `// see ${TS_IGNORE}d and x${ESLINT}\n`)).toEqual([])
  })

  it("a regex right after an if/while/for/with condition is a regex, not a comment (R19)", () => {
    expect(scanText("src/a.ts", `if (true) /[//] ${OXLINT}/.test("x")`)).toEqual([])
    for (const head of ["if (f(a, (b)))", "while (x)", "for (const a of b)", "for await (const a of b)", "with (o)"]) {
      expect(scanText("src/a.ts", `${head} /\\/\\/ ${OXLINT}/.test(a)`)).toEqual([])
    }
    expect(scanText("src/a.ts", `if (a) {\n  b()\n} else if (c) /x\\/\\/ ${OXLINT}/.exec(d)\n`)).toEqual([])
  })

  it("after any other ), and after a method named like a keyword, / is still a division", () => {
    for (const code of ["const a = f(b) / 2", "const a = items.with(0, 1)[0] / 2", "const a = (b) / 2", "if (a) b = (c) / 2"]) {
      const findings = scanText("src/a.ts", `${code} // ${OXLINT}\n`)
      expect(findings.map((finding) => [finding.line, finding.col])).toEqual([[1, code.length + 5]])
    }
  })

  it("one finding per comment, even with two markers in it", () => {
    expect(scanText("src/a.ts", `/* ${ESLINT} */ /* ${OXLINT} ${TS_NOCHECK} */\n`)).toHaveLength(2)
  })
})

describe("suppressions fixture", () => {
  it("violations/suppression-ts-expect-error gives exactly one inline-suppression, on the suppressed line", () => {
    const url = new URL("../../../../fixtures/violations/suppression-ts-expect-error/src/billing/a.ts", import.meta.url)
    const findings = scanText("src/billing/a.ts", readFileSync(url, "utf8"))
    expect(findings.map((finding) => [finding.rule, finding.line, finding.col])).toEqual([["inline-suppression", 2, 4]])
  })

  it("clean gives none", () => {
    for (const file of ["src/billing/index.ts", "src/platform/index.ts"]) {
      const url = new URL(`../../../../fixtures/clean/${file}`, import.meta.url)
      expect(scanText(file, readFileSync(url, "utf8"))).toEqual([])
    }
  })
})

describe("ignoredFiles (R16)", () => {
  it.effect("one standard:ignored-file per tracked file an ignore rule matches, sorted, each once, naming the rule", () =>
    Effect.gen(function*() {
      const findings = yield* ignoredFiles("/repo").pipe(Effect.provide(gitLayer({
        trackedIgnored: (root, source) =>
          Effect.succeed(
            root !== "/repo" ? [] : source === "git" ? ["src/z.ts", "src/both.ts"] : ["src/both.ts", "src/a.ts"]
          )
      })))
      const tail = "fallow doesn't see it: its imports aren't checked against standard.json, and its unused code isn't reported."
      expect(findings).toEqual([
        {
          engine: "standard",
          rule: "ignored-file",
          file: "src/a.ts",
          severity: "error",
          message: `src/a.ts is committed, but a .ignore file matches it, so ${tail}`
        },
        {
          engine: "standard",
          rule: "ignored-file",
          file: "src/both.ts",
          severity: "error",
          message: "src/both.ts is committed, but a git ignore rule (.gitignore, .git/info/exclude or the global " +
            `excludes file) matches it, so ${tail}`
        },
        expect.objectContaining({ file: "src/z.ts", message: expect.stringContaining("a git ignore rule") })
      ])
    }))

  it.effect("no tracked file ignored → none", () =>
    Effect.gen(function*() {
      expect(yield* ignoredFiles("/repo").pipe(Effect.provide(gitLayer({})))).toEqual([])
    }))
})

describe("unsupportedFiles", () => {
  it("one standard:unsupported-file per .tsx and .jsx file, none for other kinds or under node_modules", () => {
    expect(unsupportedFiles([
      "src/ui/view.tsx",
      "src/a.ts",
      "src/legacy/widget.jsx",
      "src/b.mts",
      "node_modules/x/y.tsx"
    ])).toEqual([
      {
        engine: "standard",
        rule: "unsupported-file",
        file: "src/legacy/widget.jsx",
        severity: "error",
        message: "src/legacy/widget.jsx is TSX/JSX, which this version of the standard doesn't check."
      },
      {
        engine: "standard",
        rule: "unsupported-file",
        file: "src/ui/view.tsx",
        severity: "error",
        message: "src/ui/view.tsx is TSX/JSX, which this version of the standard doesn't check."
      }
    ])
  })
})
