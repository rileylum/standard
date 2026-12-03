import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { Files, layer, Process } from "../../src/platform/index.ts"

/**
 * packages/rules/scripts/release.ts (design P9, R6), run on a temp clone of this repo. The clone's gates are stubbed in its root
 * package.json (the real ones would run this test again), and its version is 9.9.9, so the cases don't depend on
 * the real changelog or on any rule's since.
 */

const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url))
const script = join(repoRoot, "packages/rules/scripts/release.ts")
const VERSION = "9.9.9"
const TIMEOUT = 60_000

interface Setup {
  /** packages/rules/CHANGELOG.md's text; null leaves the clone without one. */
  readonly changelog?: string | null
  readonly failingGate?: string
  readonly extraRuleDoc?: boolean
  /** The extra rule doc's engine: its folder and its id's prefix. standard by default. */
  readonly ruleEngine?: string
  /** Tags the clone's HEAD as the previous release, v9.9.8, then changes this engine's version (R22). */
  readonly bumped?: string
}

const git = (root: string, args: ReadonlyArray<string>) =>
  Effect.gen(function*() {
    const proc = yield* Process
    const result = yield* proc.run("git", [
      "-c",
      "user.name=release-test",
      "-c",
      "user.email=release-test@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "tag.gpgsign=false",
      ...args
    ], root)
    if (result.code !== 0) {
      return yield* Effect.die(new Error(`git ${args.join(" ")}: ${result.stderr}`))
    }
    return result.stdout.trim()
  })

const gateScript = (gate: string, failingGate: string | undefined) =>
  gate === failingGate ? "exit 3" : `echo gate:${gate}`

const rootPackageJson = (failingGate: string | undefined) =>
  `${JSON.stringify({
    name: "standard",
    private: true,
    packageManager: "pnpm@10.32.1",
    scripts: Object.fromEntries(["test", "test:real", "check"].map((gate) => [gate, gateScript(gate, failingGate)]))
  }, null, 2)}\n`

const ruleDoc = (engine: string) =>
  `---\nid: ${engine}:release-test-rule\nfix: none\nadr: context-map\nsince: ${VERSION}\n---\n`

/** The manifest with this dependency's version changed to 99.0.0. */
const bump = (manifest: string, pkg: string): string => {
  const key = `"${pkg}": "`
  const start = manifest.indexOf(key) + key.length
  return `${manifest.slice(0, start)}99.0.0${manifest.slice(manifest.indexOf('"', start))}`
}

/** A committed clone of HEAD with stubbed gates, version 9.9.9 and the given changelog. */
const prepare = (setup: Setup = {}) =>
  Effect.gen(function*() {
    const files = yield* Files
    const root = join(mkdtempSync(join(tmpdir(), "release-")), "repo")
    // Without the repo's own tags: the clone's previous release is only the one a case makes.
    yield* git(repoRoot, ["clone", "--quiet", "--no-tags", repoRoot, root])
    if (setup.bumped !== undefined) {
      yield* git(root, ["tag", "-a", "v9.9.8", "-m", "v9.9.8"])
    }
    const manifestPath = join(root, "packages/rules/package.json")
    const manifest = (yield* files.read(manifestPath)).replace(/"version": "[^"]*"/, `"version": "${VERSION}"`)
    yield* files.write(manifestPath, setup.bumped === undefined ? manifest : bump(manifest, setup.bumped))
    yield* files.write(join(root, "package.json"), rootPackageJson(setup.failingGate))
    const changelog = join(root, "packages/rules/CHANGELOG.md")
    if (setup.changelog === null) {
      yield* git(root, ["rm", "--quiet", "--ignore-unmatch", "packages/rules/CHANGELOG.md"])
    } else {
      yield* files.write(changelog, setup.changelog ?? `# Changelog\n\n## ${VERSION} — test\n\nNothing.\n`)
    }
    if (setup.extraRuleDoc === true) {
      const engine = setup.ruleEngine ?? "standard"
      yield* files.write(join(root, `packages/rules/docs/rules/${engine}/release-test-rule.md`), ruleDoc(engine))
    }
    yield* git(root, ["add", "-A"])
    yield* git(root, ["commit", "--quiet", "--allow-empty", "-m", "release test setup"])
    return root
  })

const release = (root: string, args: ReadonlyArray<string> = [VERSION]) =>
  Effect.gen(function*() {
    const proc = yield* Process
    return yield* proc.run(process.execPath, [script, ...args], root)
  })

/** Runs body on a prepared clone and removes the clone afterwards. */
const inClone = <A>(setup: Setup, body: (root: string) => Effect.Effect<A, unknown, Process | Files>) =>
  Effect.acquireUseRelease(
    prepare(setup),
    body,
    (root) => Effect.sync(() => rmSync(join(root, ".."), { recursive: true, force: true }))
  ).pipe(Effect.provide(layer), Effect.orDie)

describe("packages/rules/scripts/release.ts", () => {
  it.effect("ready: runs the gates in order and prints the tag command for HEAD, without tagging", () =>
    inClone({}, (root) =>
      Effect.gen(function*() {
        const result = yield* release(root)
        const head = yield* git(root, ["rev-parse", "HEAD"])
        expect(result.code).toBe(0)
        expect(result.stdout).toContain(`git tag -a v${VERSION} -m "v${VERSION}" ${head}`)
        const gates = result.stdout.split("\n").filter((line) => line.startsWith("gate:"))
        expect(gates).toEqual(["gate:test", "gate:test:real", "gate:check"])
        expect(yield* git(root, ["tag", "--list"])).toBe("")
      })), TIMEOUT)

  it.effect("a dirty tree: refuses before any gate", () =>
    inClone({}, (root) =>
      Effect.gen(function*() {
        const files = yield* Files
        yield* files.write(join(root, "README.md"), "changed\n")
        const result = yield* release(root)
        expect(result.code).toBe(1)
        expect(result.stderr).toContain("the tree is dirty")
        expect(result.stdout).not.toContain("gate:")
        expect(result.stdout).not.toContain("git tag")
      })), TIMEOUT)

})

describe("packages/rules/scripts/release.ts: the changelog", () => {
  it.effect("no changelog entry for the version: refuses", () =>
    inClone({ changelog: "# Changelog\n\n## 9.9.8\n\nOlder.\n" }, (root) =>
      Effect.gen(function*() {
        const result = yield* release(root)
        expect(result.code).toBe(1)
        expect(result.stderr).toContain(`CHANGELOG.md has no "## ${VERSION}" entry`)
        expect(result.stdout).not.toContain("git tag")
      })), TIMEOUT)

  it.effect("no changelog inside the package: refuses, though the repo root has one", () =>
    inClone({ changelog: null }, (root) =>
      Effect.gen(function*() {
        const files = yield* Files
        yield* files.write(join(root, "CHANGELOG.md"), `# Changelog\n\n## ${VERSION}\n\nAt the root.\n`)
        yield* git(root, ["add", "-A"])
        yield* git(root, ["commit", "--quiet", "-m", "a root changelog only"])
        const result = yield* release(root)
        expect(result.code).toBe(1)
        expect(result.stderr).toContain("packages/rules/CHANGELOG.md is missing")
        expect(result.stdout).not.toContain("gate:")
      })), TIMEOUT)

  it.effect("an entry that leaves out a rule new in the version: refuses and names the rule", () =>
    inClone({ extraRuleDoc: true }, (root) =>
      Effect.gen(function*() {
        const result = yield* release(root)
        expect(result.code).toBe(1)
        expect(result.stderr).toContain("standard:release-test-rule")
        expect(result.stdout).not.toContain("git tag")
      })), TIMEOUT)

  it.effect("the same rule listed in the entry: ready", () =>
    inClone({
      extraRuleDoc: true,
      changelog: `# Changelog\n\n## ${VERSION}\n\n- \`standard:release-test-rule\`: fix it.\n\n## 9.9.8\n`
    }, (root) =>
      Effect.gen(function*() {
        const result = yield* release(root)
        expect(result.code).toBe(0)
      })), TIMEOUT)

})

const changelogWith = (line: string) => `# Changelog\n\n## ${VERSION}\n\n${line}\n\n## 9.9.8\n`

describe("packages/rules/scripts/release.ts: an engine bump moves since (R22)", () => {
  it.effect("fallow bumped since v9.9.8, with no fallow rule since 9.9.9 and no no-stricter line: refuses before any gate", () =>
    inClone({ bumped: "fallow" }, (root) =>
      Effect.gen(function*() {
        const result = yield* release(root)
        expect(result.code).toBe(1)
        expect(result.stderr).toContain("these engines changed since v9.9.8")
        expect(result.stderr).toContain("fallow 3.52.0 → 99.0.0 (rules fallow:*)")
        expect(result.stderr).toContain("no-stricter: <package>")
        expect(result.stdout).not.toContain("gate:")
      })), TIMEOUT)

  it.effect("a rule of another engine with since 9.9.9 doesn't count: refuses", () =>
    inClone({
      bumped: "@cloudflare/oxlint-config",
      extraRuleDoc: true,
      changelog: changelogWith("- `standard:release-test-rule`: fix it.")
    }, (root) =>
      Effect.gen(function*() {
        const result = yield* release(root)
        expect(result.code).toBe(1)
        expect(result.stderr).toContain("@cloudflare/oxlint-config 0.2.0 → 99.0.0 (rules oxlint:*)")
      })), TIMEOUT)

  it.effect("a fallow rule with since 9.9.9, listed in the entry: ready", () =>
    inClone({
      bumped: "fallow",
      extraRuleDoc: true,
      ruleEngine: "fallow",
      changelog: changelogWith("- `fallow:release-test-rule`: baseline it.")
    }, (root) =>
      Effect.gen(function*() {
        expect((yield* release(root)).code).toBe(0)
      })), TIMEOUT)

  it.effect("a `no-stricter: fallow` line in the entry: ready", () =>
    inClone({ bumped: "fallow", changelog: changelogWith("Engines: fallow 99.0.0, `no-stricter: fallow`.") }, (root) =>
      Effect.gen(function*() {
        expect((yield* release(root)).code).toBe(0)
      })), TIMEOUT)
})

describe("packages/rules/scripts/release.ts: gates and usage", () => {
  it.effect("a failing gate: refuses and runs no later gate", () =>
    inClone({ failingGate: "test:real" }, (root) =>
      Effect.gen(function*() {
        const result = yield* release(root)
        expect(result.code).toBe(1)
        expect(result.stderr).toContain("pnpm test:real failed")
        expect(result.stdout).not.toContain("gate:check")
        expect(result.stdout).not.toContain("git tag")
      })), TIMEOUT)

  it.effect("a package version other than the one released: refuses", () =>
    inClone({}, (root) =>
      Effect.gen(function*() {
        const result = yield* release(root, ["9.9.10"])
        expect(result.code).toBe(1)
        expect(result.stderr).toContain("not 9.9.10")
      })), TIMEOUT)

  it.effect("no version or a malformed one: usage, exit 2", () =>
    inClone({}, (root) =>
      Effect.gen(function*() {
        expect((yield* release(root, [])).code).toBe(2)
        expect((yield* release(root, ["v1.0"])).code).toBe(2)
      })), TIMEOUT)
})
