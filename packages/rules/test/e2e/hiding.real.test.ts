import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { check, commitAll, copyFixture, findingsOf, read, realLayer, rulesOf, write } from "../support/index.ts"

/**
 * The check binary, end to end: what a project can write into its own tree that would hide code from the checks, and
 * that check reports instead.
 */

describe("a disable comment is reported once, as what it is", () => {
  it.effect("an oxlint-disable comment that hides nothing → only standard:inline-suppression, not oxlint:parse-error", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      const file = "src/billing/index.ts"
      const text = yield* read(`${root}/${file}`)
      yield* write(root, file, `// ${["oxlint", "disable-next-line"].join("-")} no-console\n${text}`)
      yield* commitAll(root, "an unused disable comment")
      const run = yield* check(root, ["--format", "json"])
      expect(rulesOf(run)).toEqual(["standard:inline-suppression"])
      expect(run.code).toBe(1)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})

describe("a file name can't drive the reader's terminal", () => {
  it.effect(String.raw`a committed file named with an escape sequence → printed as \x1b in human output`, () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      yield* write(root, "src/billing/a\u001b[8mhiddenx.ts", "export const hidden = 1\n")
      yield* commitAll(root, "a file name with an escape sequence")
      const run = yield* check(root)
      expect(run.stdout).toContain(String.raw`src/billing/a\x1b[8mhiddenx.ts`)
      expect(run.stdout).not.toContain("\u001b")
      expect(run.code).toBe(1)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})

/** A platform file that imports billing, which standard.json doesn't let platform use. */
const SNEAKY = [
  `import { Effect } from "effect"`,
  `import { greet } from "../billing/index.ts"`,
  "",
  "/** Greets twice. */",
  "export const greetTwice: Effect.Effect<void> = Effect.andThen(greet, greet)",
  ""
].join("\n")

describe("an ignore file can't hide committed code (R16)", () => {
  for (const [ignoreFile, pattern] of [[".ignore", "/src/platform/sneaky.ts"], [".gitignore", "sneaky.ts"]] as const) {
    it.effect(`a forbidden import in a committed file that ${ignoreFile} matches → standard:ignored-file`, () =>
      Effect.gen(function*() {
        const root = yield* copyFixture("clean")
        yield* write(root, "src/platform/sneaky.ts", SNEAKY)
        yield* commitAll(root, "platform imports billing")
        expect(rulesOf(yield* check(root, ["--format", "json"]))).toContain("standard:forbidden-dependency")

        const existing = ignoreFile === ".gitignore" ? yield* read(`${root}/.gitignore`) : ""
        yield* write(root, ignoreFile, `${existing}${pattern}\n`)
        yield* commitAll(root, `${ignoreFile} hides it`)
        const run = yield* check(root, ["--format", "json"])
        expect(rulesOf(run)).toEqual(["standard:ignored-file"])
        expect(run.code).toBe(1)
      }).pipe(Effect.scoped, Effect.provide(realLayer)))
  }
})

describe("an override can't swap in what the pin check passed (R18)", () => {
  const branch = "git+ssh://git@example.invalid/org/standard.git#rules-package/9-release"
  const overrides: ReadonlyArray<readonly [string, (current: string) => string]> = [
    ["pnpm-workspace.yaml", () => `overrides:\n  "@standard/rules": "${branch}"\n`],
    ["package.json", (current) => current.replace(/\n\}\s*$/u, `,\n  "pnpm": { "overrides": { "@standard/rules": "${branch}" } }\n}\n`)]
  ]
  for (const [file, edit] of overrides) {
    it.effect(`@standard/rules overridden to a branch in ${file} → standard:unpinned-dependency there`, () =>
      Effect.gen(function*() {
        const root = yield* copyFixture("clean")
        const current = file === "package.json" ? yield* read(`${root}/${file}`) : ""
        yield* write(root, file, edit(current))
        yield* commitAll(root, "override the standard")
        const run = yield* check(root, ["--format", "json"])
        expect(findingsOf(run).map((finding) => [`${finding.engine}:${finding.rule}`, finding.file])).toEqual([
          ["standard:unpinned-dependency", file]
        ])
        expect(run.code).toBe(1)
      }).pipe(Effect.scoped, Effect.provide(realLayer)))
  }
})

describe("a JSDoc visibility tag doesn't hide an unused export", () => {
  for (const tag of ["@internal", "@public", "@alpha", "@beta"]) {
    it.effect(`${tag} on the unused export → still fallow:unused-export`, () =>
      Effect.gen(function*() {
        const root = yield* copyFixture("violations/fallow-unused-export")
        const file = "src/platform/index.ts"
        const text = yield* read(`${root}/${file}`)
        yield* write(root, file, text.replace("/** Exported, but no module imports it. */", `/** ${tag} */`))
        yield* commitAll(root, `tag the export ${tag}`)
        const run = yield* check(root, ["--format", "json"])
        expect(rulesOf(run)).toEqual(["fallow:unused-export"])
        expect(run.code).toBe(1)
      }).pipe(Effect.scoped, Effect.provide(realLayer)))
  }
})
