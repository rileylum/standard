import { describe, expect, it } from "@effect/vitest"
import { readFileSync } from "node:fs"
import { Effect, Layer } from "effect"
import { filesLayer, gitLayer } from "../platform/testing/index.ts"
import { check, isPinned, PackageJsonInvalid, PackageJsonMissing, parse, read } from "./index.ts"
import type { PackageJson } from "./index.ts"

const TYPESCRIPT = "7.0.2"
const ruleIds = (findings: ReadonlyArray<{ readonly engine: string; readonly rule: string }>) =>
  findings.map((finding) => `${finding.engine}:${finding.rule}`)

type Sections = Readonly<Record<string, Readonly<Record<string, string>>>>

const pkg = (file: string, json: Sections): PackageJson => {
  const text = `${JSON.stringify(json, null, 2)}\n`
  return Effect.runSync(parse(file, text))
}

/** A root package.json that satisfies the typescript pin, plus the given dependencies. */
const root = (dependencies: Record<string, string>): PackageJson =>
  pkg("package.json", { dependencies, devDependencies: { typescript: TYPESCRIPT } })

/** check on a root package.json that declares @standard/rules as a git dependency at the given ref. */
const standardAt = (ref: string) =>
  check([pkg("package.json", {
    devDependencies: {
      "@standard/rules": `git+ssh://git@example.com/org/standard.git#${ref}&path:packages/rules`,
      typescript: "7.0.2"
    }
  })], { typescript: "7.0.2" })

/** check on a root package.json that declares @standard/rules at the given spec. */
const standardSpec = (spec: string) =>
  check([pkg("package.json", { devDependencies: { "@standard/rules": spec, typescript: TYPESCRIPT } })], {
    typescript: TYPESCRIPT
  })

describe("pins.check: unpinned-dependency", () => {
  for (const spec of ["^1.2.0", "~1", "latest", ">=2"]) {
    it(`"${spec}" gives one finding`, () => {
      const findings = check([root({ left: spec })], { typescript: TYPESCRIPT })
      expect(ruleIds(findings)).toEqual(["standard:unpinned-dependency"])
      expect(findings[0]).toMatchObject({ file: "package.json", line: 3, severity: "error" })
      expect(findings[0]?.message).toContain(`"${spec}"`)
    })
  }

  for (const spec of ["4.1.7", "workspace:*"]) {
    it(`"${spec}" gives none`, () => {
      expect(check([root({ left: spec })], { typescript: TYPESCRIPT })).toEqual([])
    })
  }

  it("a git dependency is pinned only with a 40-character sha or a v<semver> tag, with or without &path:", () => {
    const pinned = [
      "git+ssh://git@example.com/org/standard.git#v0.1.0&path:packages/rules",
      "git+ssh://git@example.com/org/standard.git#v0.1.0",
      "git+https://example.com/org/standard.git#0123456789abcdef0123456789abcdef01234567",
      "github:org/repo#v1.0.0",
      "https://example.com/org/standard.git#v0.1.0",
      "https://example.com/org/standard.git#v0.1.0&path:packages/rules"
    ]
    const unpinned = [
      "git+ssh://git@example.com/org/standard.git",
      "git+ssh://git@example.com/org/standard.git#path:packages/rules",
      "git+ssh://git@example.com/org/standard.git#semver:^1.0.0",
      "github:org/repo#main",
      "git+ssh://git@h/o/r.git#main&path:packages/rules",
      "git+https://example.com/org/repo.git#0123abc",
      "github:org/repo#release-1",
      "https://example.com/org/standard.git#main"
    ]
    expect(pinned.filter((spec) => !isPinned(spec))).toEqual([])
    expect(unpinned.filter(isPinned)).toEqual([])
  })

  it("@standard/rules pinned to a commit, not a v<semver> tag → unpinned-dependency saying the growth check needs the tag", () => {
    const sha = "0123456789abcdef0123456789abcdef01234567"
    const [onSha] = standardAt(sha)
    expect(onSha?.rule).toBe("unpinned-dependency")
    expect(onSha?.message).toContain("release tag")
    expect(standardAt("v0.1.0")).toEqual([])
    expect(standardAt("main").map((finding) => finding.rule)).toEqual(["unpinned-dependency"])
  })

  it("@standard/rules at an exact version, an npm alias at one, a tag after path:, or workspace: → none (R9)", () => {
    expect(standardSpec("0.1.0")).toEqual([])
    expect(standardSpec("npm:@standard/rules@0.1.0")).toEqual([])
    expect(standardSpec("git+ssh://git@example.com/org/standard.git#path:packages/rules&v0.1.0")).toEqual([])
    expect(standardSpec("workspace:*")).toEqual([])
  })

  it("@standard/rules at a file: or link: path → one unpinned-dependency saying a path names no version (R9)", () => {
    for (const spec of ["file:../standard/packages/rules", "link:../standard/packages/rules"]) {
      const findings = standardSpec(spec)
      expect(ruleIds(findings)).toEqual(["standard:unpinned-dependency"])
      expect(findings[0]?.message).toContain("a local path, which names no version")
    }
  })

  it("another package at a file: or link: path stays pinned", () => {
    expect(check([root({ left: "file:../left", right: "link:../right" })], { typescript: TYPESCRIPT })).toEqual([])
  })

  it("covers dependencies, devDependencies and optionalDependencies of every package.json", () => {
    const findings = check([
      root({}),
      pkg("packages/a/package.json", {
        dependencies: { one: "^1.0.0" },
        devDependencies: { two: "~2.0.0" },
        optionalDependencies: { three: "*" },
        peerDependencies: { four: "^4.0.0" }
      })
    ], { typescript: TYPESCRIPT })
    expect(findings.map((finding) => [finding.rule, finding.file, finding.line])).toEqual([
      ["unpinned-dependency", "packages/a/package.json", 3],
      ["unpinned-dependency", "packages/a/package.json", 6],
      ["unpinned-dependency", "packages/a/package.json", 9]
    ])
  })
})

describe("pins.check: effect-version", () => {
  it(`effect: "3.22.6" gives effect-version`, () => {
    expect(ruleIds(check([root({ effect: "3.22.6" })], { typescript: TYPESCRIPT }))).toEqual([
      "standard:effect-version"
    ])
  })

  it(`effect: "4.1.7" gives none, in any package.json`, () => {
    const nested = pkg("packages/a/package.json", { devDependencies: { effect: "4.1.7" } })
    expect(check([root({ effect: "4.1.7" }), nested], { typescript: TYPESCRIPT })).toEqual([])
  })

  it("effect at a range is unpinned and not an exact 4.x version", () => {
    const nested = pkg("packages/a/package.json", { dependencies: { effect: "^4.1.7" } })
    expect(check([root({}), nested], { typescript: TYPESCRIPT }).map((f) => [f.rule, f.file])).toEqual([
      ["unpinned-dependency", "packages/a/package.json"],
      ["effect-version", "packages/a/package.json"]
    ])
  })
})

describe("pins.check: typescript-version", () => {
  it(`root typescript "7.0.1" with { typescript: "7.0.2" } gives one typescript-version`, () => {
    const findings = check([pkg("package.json", { devDependencies: { typescript: "7.0.1" } })], { typescript: "7.0.2" })
    expect(ruleIds(findings)).toEqual(["standard:typescript-version"])
    expect(findings[0]).toMatchObject({ file: "package.json", line: 3 })
  })

  it("no typescript gives one, on package.json", () => {
    const findings = check([pkg("package.json", { dependencies: { effect: "4.1.7" } })], { typescript: "7.0.2" })
    expect(ruleIds(findings)).toEqual(["standard:typescript-version"])
    expect(findings[0]?.file).toBe("package.json")
    expect(findings[0]?.line).toBeUndefined()
  })

  it(`"7.0.2" gives none, in dependencies or devDependencies`, () => {
    expect(check([pkg("package.json", { devDependencies: { typescript: "7.0.2" } })], { typescript: "7.0.2" }))
      .toEqual([])
    expect(check([pkg("package.json", { dependencies: { typescript: "7.0.2" } })], { typescript: "7.0.2" }))
      .toEqual([])
  })

  it("only the root package.json counts", () => {
    const nested = pkg("packages/a/package.json", { devDependencies: { typescript: "7.0.2" } })
    expect(ruleIds(check([pkg("package.json", {}), nested], { typescript: "7.0.2" }))).toEqual([
      "standard:typescript-version"
    ])
  })
})

describe("pins.parse and pins.read", () => {
  it.effect("a package.json that isn't JSON gives PackageJsonInvalid", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(parse("package.json", "{ nope"))
      expect(error).toBeInstanceOf(PackageJsonInvalid)
      expect(error.file).toBe("package.json")
      expect(error.message).toBe(
        "package.json is not valid JSON. Fix its syntax (a trailing comma or a missing quote is the usual cause)."
      )
    }))

  it.effect("a dependency that isn't a version string gives PackageJsonInvalid naming the field", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(parse("package.json", `{ "dependencies": { "effect": 4 } }`))
      expect(error.message).toContain("package.json: dependencies.effect: ")
      expect(error.message).toContain(`"effect": "4.1.7"`)
    }))

  it.effect("no package.json at the root gives PackageJsonMissing", () =>
    Effect.gen(function*() {
      const layer = Effect.provide(Layer.mergeAll(
        gitLayer({ tracked: () => Effect.succeed(["src/a.ts"]), untracked: () => Effect.succeed([]) }),
        filesLayer({ "/repo/src/a.ts": "" })
      ))
      const error = yield* Effect.flip(read("/repo").pipe(layer))
      expect(error).toBeInstanceOf(PackageJsonMissing)
    }))

  it.effect("read gives every package.json git sees, root first, skipping node_modules and deleted files", () =>
    Effect.gen(function*() {
      const layer = Effect.provide(Layer.mergeAll(
        gitLayer({
          tracked: () => Effect.succeed(["packages/b/package.json", "package.json", "gone/package.json", "src/a.ts"]),
          untracked: () => Effect.succeed(["packages/a/package.json", "node_modules/x/package.json"])
        }),
        filesLayer({
          "/repo/package.json": "{}",
          "/repo/packages/a/package.json": "{}",
          "/repo/packages/b/package.json": "{}",
          "/repo/node_modules/x/package.json": "{}"
        })
      ))
      const found = yield* read("/repo").pipe(layer)
      expect(found.map((p) => p.file)).toEqual(["package.json", "packages/a/package.json", "packages/b/package.json"])
    }))
})

const fixture = (name: string): PackageJson => {
  const url = new URL(`../../../../fixtures/${name}/package.json`, import.meta.url)
  return Effect.runSync(parse("package.json", readFileSync(url, "utf8")))
}

describe("pins fixtures", () => {
  it("clean gives none", () => {
    expect(check([fixture("clean")], { typescript: TYPESCRIPT })).toEqual([])
  })

  for (const rule of ["unpinned-dependency", "effect-version", "typescript-version"]) {
    it(`violations/pins-${rule} gives exactly standard:${rule}`, () => {
      expect(ruleIds(check([fixture(`violations/pins-${rule}`)], { typescript: TYPESCRIPT }))).toEqual([
        `standard:${rule}`
      ])
    })
  }
})
