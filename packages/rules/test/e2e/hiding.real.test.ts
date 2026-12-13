import { describe, expect, it } from "@effect/vitest"
import { Effect, FileSystem } from "effect"
import { append, check, commitAll, copyFixture, findingsOf, fixturesDir, git, read, realLayer, rulesOf, write } from "../support/index.ts"
import type { Run } from "../support/index.ts"

/**
 * The check binary, end to end: what a project can write into its own tree that would hide code from the checks, and
 * that check reports instead; and the baseline, the one sanctioned way to hide findings, with what check says about it.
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

/** A JavaScript file in billing with a type error that only a type check of JavaScript finds. */
const LEGACY_JS = "/** @param {number} cents */\nexport const legacy = (cents) => cents.toUpperCase()\n"

describe("allowJs alone can't take JavaScript out of the type check (R20)", () => {
  it.effect("a JS file with a type error: untyped-file until checkJs or // @ts-check, then ts:type-error", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      const config = yield* read(`${root}/tsconfig.json`)
      const withOptions = (options: string) => config.replace(`"noEmit": true,`, `"noEmit": true, ${options}`)
      yield* write(root, "src/billing/legacy.js", LEGACY_JS)
      yield* write(root, "tsconfig.json", withOptions(`"allowJs": true,`))
      yield* commitAll(root, "a JavaScript file under allowJs")
      const allowed = yield* check(root, ["--format", "json"])
      expect(findingsOf(allowed).map((finding) => `${finding.engine}:${finding.rule} ${finding.file}`)).toContain(
        "standard:untyped-file src/billing/legacy.js"
      )
      expect(findingsOf(allowed).find((finding) => finding.rule === "untyped-file")?.message).toContain(`"checkJs": true`)
      expect(allowed.code).toBe(1)

      yield* write(root, "src/billing/legacy.js", `// @ts-check\n${LEGACY_JS}`)
      const pragma = yield* check(root, ["--format", "json"])
      expect(rulesOf(pragma)).toContain("ts:type-error")
      expect(rulesOf(pragma)).not.toContain("standard:untyped-file")

      yield* write(root, "src/billing/legacy.js", LEGACY_JS)
      yield* write(root, "tsconfig.json", withOptions(`"allowJs": true, "checkJs": true,`))
      const checked = yield* check(root, ["--format", "json"])
      expect(rulesOf(checked)).toContain("ts:type-error")
      expect(rulesOf(checked)).not.toContain("standard:untyped-file")
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})


/** Adds an exported function to the baseline fixture's legacy.ts and re-exports it from billing's entry, so it's used. */
const addLegacy = (root: string, name: string, code: string) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const entry = `${root}/src/billing/index.ts`
    yield* append(root, "src/billing/legacy.ts", code)
    const text = yield* fs.readFileString(entry)
    yield* fs.writeFileString(entry, text.replace("export { charge, refund }", `export { charge, refund, ${name} }`))
  }).pipe(Effect.orDie)
/** A run's findings as "engine:rule file", in output order. */
const located = (run: Run): ReadonlyArray<string> => findingsOf(run).map((finding) => `${finding.engine}:${finding.rule} ${finding.file}`)

/** The fixture's baseline names no ADR, so every run that applies it warns once for its one rule. */
const UNEXPLAINED = "standard:baseline-unexplained .standard/baseline.json"

describe("a worktree can't hold code the project runs (design R1, review 2)", () => {
  it.effect("imports into a worktree at lib/ and one .gitignore hides → standard:worktree-import at the importer, each", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      yield* append(root, ".gitignore", ".claude/worktrees/\n")
      yield* commitAll(root, "ignore Claude's worktrees")
      for (const folder of ["lib", ".claude/worktrees/agent-x"]) {
        yield* git(root, ["worktree", "add", "--quiet", "--detach", folder])
        yield* write(root, `${folder}/src/billing/extra.ts`, "/** Added in the worktree. */\nexport const extra = 1\n")
      }
      expect(rulesOf(yield* check(root, ["--format", "json"]))).toEqual([])
      yield* write(root, "src/billing/extra.ts", [
        "/** The worktrees' additions. */",
        "export { extra } from \"../../lib/src/billing/extra.ts\"",
        "export { extra as other } from \"../../.claude/worktrees/agent-x/src/billing/extra.ts\"",
        ""
      ].join("\n"))
      yield* append(root, "src/billing/index.ts", "\nexport { extra, other } from \"./extra.ts\"\n")
      const run = yield* check(root, ["--format", "json"])
      expect(rulesOf(run)).toEqual(["standard:worktree-import"])
      expect(findingsOf(run).map((finding) => finding.message.split(" (")[0] ?? "").sort((a, b) => a.localeCompare(b)))
        .toEqual([
          "src/billing/extra.ts brings in .claude/worktrees/agent-x/src/billing/extra.ts",
          "src/billing/extra.ts brings in lib/src/billing/extra.ts"
        ])
      expect(run.code).toBe(1)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})

/** A third global-Error failure in legacy.ts: one more effect:globalErrorInEffectFailure warning. */
const thirdFailure = `
export const settle = (amount: number): Effect.Effect<number, Error> =>
  amount > 0 ? Effect.succeed(amount) : Effect.fail(new Error("settle must be positive"))
`

describe("baselines", () => {
  it.effect("the committed baseline covers its findings → exit 0, with a warning that no ADR explains it", () =>
    Effect.gen(function*() {
      const run = yield* check(yield* copyFixture("baseline"), ["--format", "json"])
      expect(findingsOf(run)).toEqual([expect.objectContaining({
        engine: "standard",
        rule: "baseline-unexplained",
        file: ".standard/baseline.json",
        severity: "warning",
        message: "effect:globalErrorInEffectFailure has 2 baselined findings but no ADR."
      })])
      expect(run.code).toBe(0)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("save writes the baseline that covers this run's findings", () =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const root = yield* copyFixture("baseline")
      yield* fs.remove(`${root}/.standard/baseline.json`)
      expect(rulesOf(yield* check(root, ["--format", "json"]))).toEqual(["effect:globalErrorInEffectFailure"])

      const saved = yield* check(root, ["--save-baseline", "--format", "json"])
      // Saved without --rule, so no ADR explains it: only the warning that says so is left.
      expect(located(saved)).toEqual([UNEXPLAINED])
      expect(saved.code).toBe(0)
      expect(saved.stderr).toContain("effect:globalErrorInEffectFailure: 2 findings in 1 file")
      expect(yield* read(`${root}/.standard/baseline.json`)).toBe(yield* read(`${fixturesDir}/baseline/.standard/baseline.json`))
    }).pipe(Effect.orDie, Effect.scoped, Effect.provide(realLayer)))

  it.effect("save one rule with --adr → the baseline names the ADR, and check exits 0 with no baseline-unexplained", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("baseline")
      yield* write(root, "docs/adr/legacy-billing.md", "# ADR: legacy billing keeps its global Error failures\n")
      const rule = "effect:globalErrorInEffectFailure"
      const saved = yield* check(root, ["--save-baseline", "--rule", rule, "--adr", "docs/adr/legacy-billing.md"])
      expect(saved.code).toBe(0)
      expect(JSON.parse(yield* read(`${root}/.standard/baseline.json`)).adrs).toEqual({ [rule]: "docs/adr/legacy-billing.md" })
      const run = yield* check(root, ["--format", "json"])
      expect(findingsOf(run)).toEqual([])
      expect(run.code).toBe(0)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("save, then add a violation → exit 1 with only the new one", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("baseline")
      expect((yield* check(root, ["--save-baseline"])).code).toBe(0)
      yield* addLegacy(root, "audit", "\nexport const audit = (): void => {\n  console.log(\"audit\")\n}\n")
      const run = yield* check(root, ["--format", "json"])
      expect(rulesOf(run)).toEqual(["oxlint:eslint/no-console", "standard:baseline-unexplained"])
      expect(run.code).toBe(1)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("a count above the baseline reports every finding of that (rule, file)", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("baseline")
      yield* addLegacy(root, "settle", thirdFailure)
      const run = yield* check(root, ["--format", "json"])
      expect(located(run)).toEqual([
        UNEXPLAINED,
        ...Array.from({ length: 3 }, () => "effect:globalErrorInEffectFailure src/billing/legacy.ts")
      ])
      expect(run.code).toBe(0)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))

  it.effect("raising a count in the saved baseline → baseline-growth against the base ref", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("baseline")
      yield* git(root, ["checkout", "--quiet", "-b", "feature"])
      yield* addLegacy(root, "settle", thirdFailure)
      const run = yield* check(root, ["--save-baseline", "--fail-on-baseline-growth", "--format", "json"])
      expect(located(run)).toEqual(["standard:baseline-growth .standard/baseline.json", UNEXPLAINED])
      expect(run.code).toBe(1)

      // The growth check is on by default when CI is set, and off otherwise.
      expect((yield* check(root, [], { ci: true })).code).toBe(1)
      expect((yield* check(root)).code).toBe(0)
      expect((yield* check(root, ["--no-fail-on-baseline-growth"], { ci: true })).code).toBe(0)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})

describe("the base's overrides can't hide growth (R18)", () => {
  it.effect("overrides of the standard that disagree → the raised count is still an error, and a warning names both", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("baseline")
      const manifest = JSON.parse(yield* read(`${root}/package.json`))
      // Read as "removed", the "-" would make every rule new and hide the growth; pnpm 10.32.1 happened to install 0.4.0 here.
      const overrides = { "@standard/rules@^0.4": "-", "@standard/rules@0.4.0": "0.4.0" }
      const devDependencies = { ...manifest.devDependencies, "@standard/rules": "0.4.0" }
      yield* write(root, "package.json", `${JSON.stringify({ ...manifest, devDependencies, pnpm: { overrides } }, null, 2)}\n`)
      yield* commitAll(root, "overrides of the standard that disagree")
      yield* git(root, ["checkout", "--quiet", "-b", "feature"])
      yield* addLegacy(root, "settle", thirdFailure)
      const run = yield* check(root, ["--save-baseline", "--fail-on-baseline-growth", "--format", "json"])
      const growth = "standard:baseline-growth .standard/baseline.json"
      expect(located(run)).toEqual([growth, growth, UNEXPLAINED])
      const [error, warning] = findingsOf(run)
      expect(error).toMatchObject({
        severity: "error",
        message: ".standard/baseline.json allows 3 effect:globalErrorInEffectFailure in src/billing/legacy.ts, up from 2 at the base ref."
      })
      expect(warning).toMatchObject({
        severity: "warning",
        message: "baseline growth checked with no rule counted as new: the base doesn't say which standard pnpm installs"
      })
      expect(warning?.fix).toMatch(/package\.json:\d+ pnpm\.overrides "@standard\/rules@\^0\.4": "-"/u)
      expect(warning?.fix).toMatch(/package\.json:\d+ pnpm\.overrides "@standard\/rules@0\.4\.0": "0\.4\.0"/u)
      expect(run.code).toBe(1)
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})

describe("baseline slack (R21)", () => {
  it.effect("one of two baselined findings fixed → a note after the summary, slack in json, the same exit code", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("baseline")
      const legacy = yield* read(`${root}/src/billing/legacy.ts`)
      yield* write(root, "src/billing/legacy.ts", legacy.replace(`Effect.fail(new Error("refund must be positive"))`, "Effect.succeed(-amount)"))
      yield* commitAll(root, "fix one of the baselined findings")
      const human = yield* check(root)
      expect(human.stdout.trimEnd().split("\n").at(-1)).toBe(
        "baseline allows 2 effect:globalErrorInEffectFailure in src/billing/legacy.ts, found 1 — run check --save-baseline to tighten it"
      )
      expect(human.code).toBe(0)
      const json = yield* check(root, ["--format", "json"])
      expect(JSON.parse(json.stdout).slack).toEqual([
        { rule: "effect:globalErrorInEffectFailure", file: "src/billing/legacy.ts", allowed: 2, found: 1 }
      ])
      // --affected sees only changed files, so it can't tell slack from a file it skipped.
      expect((yield* check(root, ["--affected"])).stdout).not.toContain("baseline allows")
    }).pipe(Effect.scoped, Effect.provide(realLayer)))
})
