import { describe, expect, expectTypeOf, it } from "@effect/vitest"
import { readFileSync } from "node:fs"
import { Effect, Layer } from "effect"
import { filesLayer, gitLayer } from "../platform/testing/index.ts"
import { workspace as readWorkspaceText } from "../spec/index.ts"
import { check, isPinned, PackageJsonInvalid, PackageJsonMissing, parse, read, readWorkspace, workspaceFile } from "./index.ts"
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

  for (const spec of ["4.2.0", "workspace:*"]) {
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
      "https://example.com/org/standard.git#main",
      "git+https://h/o/r.git#v1.0.0&main",
      "git+https://h/o/r.git#v1.0.0&semver:*",
      "github:o/r#semver:^1&v1.0.0"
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

describe("pins.check: @standard/rules's fix", () => {
  it("unpinned → the fix names a release tag and never suggests a commit sha, which is itself an error", () => {
    for (const findings of [standardAt("main"), standardSpec("^0.1.0")]) {
      expect(findings.map((finding) => finding.rule)).toEqual(["unpinned-dependency"])
      expect(findings[0]?.fix).toContain("#v0.1.0")
      expect(findings[0]?.fix).not.toMatch(/\bsha\b/u)
    }
  })
})

interface OverrideFields {
  readonly pnpm?: { readonly overrides: Readonly<Record<string, string>> }
  readonly resolutions?: Readonly<Record<string, string>>
}

/** A root package.json with the typescript pin, a pinned @standard/rules, and the given override fields. */
const withOverrides = (fields: OverrideFields): PackageJson =>
  Effect.runSync(parse(
    "package.json",
    `${
      JSON.stringify(
        { devDependencies: { "@standard/rules": "0.1.0", typescript: TYPESCRIPT }, ...fields },
        null,
        2
      )
    }\n`
  ))

const yaml = (...lines: ReadonlyArray<string>) => workspaceFile("pnpm-workspace.yaml", `${lines.join("\n")}\n`)

/** The fix of each finding on a pnpm-workspace.yaml made of these lines. */
const fixOf = (...lines: ReadonlyArray<string>) =>
  check([withOverrides({})], { typescript: TYPESCRIPT, workspace: yaml(...lines) }).map((finding) => finding.fix)

/** check on a root package.json with a pnpm-workspace.yaml that overrides @standard/rules to spec. */
const standardOverride = (spec: string) =>
  check([withOverrides({})], { typescript: TYPESCRIPT, workspace: yaml("overrides:", `  "@standard/rules": "${spec}"`) })

describe("pins.check: overrides (R18)", () => {
  it("package.json's pnpm.overrides and resolutions are held to the pin rules, at their lines", () => {
    const findings = check([withOverrides({
      pnpm: { overrides: { left: "^1.0.0", "a>right": "2.0.0" } },
      resolutions: { "@s/x@1": "latest" }
    })], { typescript: TYPESCRIPT })
    expect(findings.map((finding) => [finding.rule, finding.file, finding.line, finding.message])).toEqual([
      [
        "unpinned-dependency",
        "package.json",
        8,
        `left is overridden to "^1.0.0" in pnpm.overrides, which is not an exact version.`
      ],
      [
        "unpinned-dependency",
        "package.json",
        13,
        `@s/x is overridden to "latest" in resolutions (as @s/x@1), which is not an exact version.`
      ]
    ])
  })

  it("pnpm-workspace.yaml's overrides too, and an entry it can't read is reported, not passed", () => {
    const workspace = yaml("packages:", "  - packages/*", "overrides:", "  left: ^1.0.0", "  right: 2.0.0", "  odd: { a: 1 }")
    const findings = check([withOverrides({})], { typescript: TYPESCRIPT, workspace })
    expect(findings.map((finding) => [finding.rule, finding.file, finding.line])).toEqual([
      ["unpinned-dependency", "pnpm-workspace.yaml", 4],
      ["unpinned-dependency", "pnpm-workspace.yaml", 6]
    ])
    expect(findings[0]?.message).toBe(`left is overridden to "^1.0.0" in overrides, which is not an exact version.`)
    expect(findings[1]?.message).toBe(
      "check can't read this entry of pnpm-workspace.yaml's overrides, so it can't tell what it installs: odd: { a: 1 }"
    )
  })

  it("an override of @standard/rules meets R4/R9: a branch is unpinned, a commit or a path names no release", () => {
    const sha = "0123456789abcdef0123456789abcdef01234567"
    expect(standardOverride(`git+ssh://git@example.com/o/standard.git#rules-package/9-release`).map((f) => f.rule)).toEqual([
      "unpinned-dependency"
    ])
    expect(standardOverride(`git+ssh://git@example.com/o/standard.git#${sha}`)[0]?.message).toContain("a commit, not a release tag")
    expect(standardOverride("link:../standard/packages/rules")[0]?.message).toContain("a local path, which names no version")
    expect(standardOverride("git+ssh://git@example.com/o/standard.git#v0.2.0&path:packages/rules")).toEqual([])
  })

  it("an override of effect or typescript meets effect-version and typescript-version", () => {
    const findings = check([withOverrides({ pnpm: { overrides: { effect: "3.22.6", typescript: "5.9.3" } } })], {
      typescript: TYPESCRIPT
    })
    expect(ruleIds(findings)).toEqual(["standard:effect-version", "standard:typescript-version"])
    expect(findings[1]?.message).toBe(
      `typescript is overridden to "5.9.3" in pnpm.overrides; the standard pins it at exactly ${TYPESCRIPT}.`
    )
  })

  it("- (remove) and $name (the root's own spec) install nothing new; a nested package.json's overrides aren't pnpm's", () => {
    const nested = Effect.runSync(parse("packages/a/package.json", JSON.stringify({ pnpm: { overrides: { x: "^1" } } })))
    expect(check([withOverrides({ pnpm: { overrides: { x: "-", effect: "$effect" } } }), nested], {
      typescript: TYPESCRIPT,
      workspace: yaml("overrides:", "  y: '-'", "  typescript: $typescript")
    })).toEqual([])
  })
})

describe("pins.check: pnpm-workspace.yaml as pnpm reads it", () => {
  it("a flow document is read like any other, so its effect override meets effect-version", () => {
    const findings = check([withOverrides({})], { typescript: TYPESCRIPT, workspace: yaml("{ overrides: { effect: 3.22.6 } }") })
    expect(findings.map((finding) => [finding.rule, finding.file, finding.line])).toEqual([
      ["effect-version", "pnpm-workspace.yaml", 1]
    ])
  })

  it("flow-style overrides and a merged override are held to the pin rules, a merged one at its anchored line", () => {
    const flow = check([withOverrides({})], { typescript: TYPESCRIPT, workspace: yaml("overrides: {left-pad: ^1.0.0}") })
    expect(flow.map((finding) => [finding.rule, finding.file, finding.line])).toEqual([["unpinned-dependency", "pnpm-workspace.yaml", 1]])
    const merged = check([withOverrides({})], {
      typescript: TYPESCRIPT,
      workspace: yaml("defaults: &d", "  left-pad: ^1.0.0", "overrides:", "  <<: *d", "  right: 2.0.0")
    })
    expect(merged.map((finding) => [finding.rule, finding.file, finding.line])).toEqual([["unpinned-dependency", "pnpm-workspace.yaml", 2]])
  })

  it("a multiline flow packages: list gives no finding on pnpm-workspace.yaml", () => {
    expect(check([withOverrides({})], { typescript: TYPESCRIPT, workspace: yaml("packages: [", "  apps/*", "]") })).toEqual([])
  })

  it("101 aliases under catalog: give no finding", () => {
    const many = Array.from({ length: 101 }, (_, n) => `  p${n}: *v`)
    expect(check([withOverrides({})], {
      typescript: TYPESCRIPT,
      workspace: yaml("packages: [apps/*]", "v: &v 1.0.0", "catalog:", ...many)
    })).toEqual([])
  })
})

describe("pins.check: a pnpm-workspace.yaml it can't read", () => {
  it("packages: that isn't a list is one standard:unreadable-workspace error at its line, and overrides are still checked", () => {
    const alone = check([withOverrides({})], { typescript: TYPESCRIPT, workspace: yaml("packages: apps/*") })
    expect(alone.map((finding) => [`${finding.engine}:${finding.rule}`, finding.severity, finding.file, finding.line])).toEqual([
      ["standard:unreadable-workspace", "error", "pnpm-workspace.yaml", 1]
    ])
    // Only packages: is unreadable, so the message doesn't say the overrides are.
    expect(alone[0]?.message).toBe(
      "check can't read pnpm-workspace.yaml here, so it can't tell which folders are packages: packages: isn't a list of globs"
    )
    expect(alone[0]?.fix).toBe("Write packages: as a list of glob strings, as packages: [apps/*] or one - apps/* per line.")
    const both = check([withOverrides({})], {
      typescript: TYPESCRIPT,
      workspace: yaml("packages: apps/*", "overrides:", "  left-pad: ^1.0.0")
    })
    expect(both.map((finding) => [finding.rule, finding.line])).toEqual([
      ["unpinned-dependency", 3],
      ["unreadable-workspace", 1]
    ])
  })

  it("a pnpm-workspace.yaml that isn't valid YAML is standard:unreadable-workspace at the parser's line, with its text", () => {
    const findings = check([withOverrides({})], { typescript: TYPESCRIPT, workspace: yaml("packages: []", "packages: []") })
    expect(findings.map((finding) => [finding.rule, finding.severity, finding.line])).toEqual([["unreadable-workspace", "error", 2]])
    expect(findings[0]?.message).toBe(
      "check can't read pnpm-workspace.yaml here, so it can't tell which folders are packages or what the file " +
        "overrides: Map keys must be unique"
    )
  })

  it("each packages: entry that isn't a glob string is its own finding at its line, with its own fix", () => {
    const entries = check([withOverrides({})], { typescript: TYPESCRIPT, workspace: yaml("packages:", "  - apps/*", "  -", "  - 5") })
    expect(entries.map((finding) => [finding.rule, finding.severity, finding.line])).toEqual([
      ["unreadable-workspace", "error", 3],
      ["unreadable-workspace", "error", 4]
    ])
    expect(entries[0]?.message).toBe(
      "check can't read pnpm-workspace.yaml here, so it can't tell which folders are packages: this packages: entry " +
        "isn't a glob string"
    )
    expect(entries[0]?.fix).toBe("Write this entry as a glob string, such as apps/*, or remove it; pnpm refuses the file as it is too.")
  })

  it("each reason the file can't be read has its own fix", () => {
    expect(fixOf("packages: [")).toEqual(["Fix the YAML in pnpm-workspace.yaml at this line; it isn't valid, even if pnpm reads it."])
    expect(fixOf("overrides:", "  <<: foo", "  a: 1.0.0")).toEqual([
      "Fix the YAML in pnpm-workspace.yaml at this line; it isn't valid, even if pnpm reads it."
    ])
    expect(fixOf("- apps/*")).toEqual([
      "Make pnpm-workspace.yaml one YAML mapping, with keys such as packages: and overrides:; pnpm refuses the file as it is too."
    ])
    expect(fixOf("packages: []", "---", "overrides: {}")).toEqual([
      "Keep pnpm-workspace.yaml to one YAML document: remove this --- and move what follows into the first; pnpm " +
        "refuses the file as it is too."
    ])
    expect(fixOf("overrides:", `  "1": ^1.0.0`, "  1: 1.0.0")).toEqual([
      `Write each key once in pnpm-workspace.yaml (1 and "1" are the same key); pnpm refuses the file as it is too.`
    ])
    expect(fixOf("a: &x", "  <<: *x")).toEqual([
      "Use fewer aliases and merge keys in pnpm-workspace.yaml, writing repeated values out (check follows at most " +
        "10 000, and nested ones multiply), and never merge a mapping into itself; pnpm reads the file, but check refuses it."
    ])
    expect(fixOf("? [overrides]", ": { left-pad: ^1.0.0 }")).toEqual([
      "Write each key of pnpm-workspace.yaml as a plain name, such as overrides:, not a list or mapping; pnpm turns " +
        "such a key into text, but check can't tell which key it is."
    ])
  })
})

describe("pins.check: effect-version", () => {
  it(`effect: "3.22.6" gives effect-version`, () => {
    expect(ruleIds(check([root({ effect: "3.22.6" })], { typescript: TYPESCRIPT }))).toEqual([
      "standard:effect-version"
    ])
  })

  it(`effect: "4.2.0" gives none, in any package.json`, () => {
    const nested = pkg("packages/a/package.json", { devDependencies: { effect: "4.2.0" } })
    expect(check([root({ effect: "4.2.0" }), nested], { typescript: TYPESCRIPT })).toEqual([])
  })

  it("effect at a range is unpinned and not an exact 4.x version", () => {
    const nested = pkg("packages/a/package.json", { dependencies: { effect: "^4.2.0" } })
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
    const findings = check([pkg("package.json", { dependencies: { effect: "4.2.0" } })], { typescript: "7.0.2" })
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

/** What readWorkspace gives for a root at /repo, in a project with these files. */
const writtenIn = (files: Record<string, string>) => readWorkspace("/repo").pipe(Effect.provide(filesLayer(files)))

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
      expect(error.message).toContain(`"effect": "4.2.0"`)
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

  it.effect("readWorkspace gives the root's pnpm-workspace.yaml as written (undefined without one), and workspaceFile its globs and overrides", () =>
    Effect.gen(function*() {
      const { read: parsed, text } = yaml("packages:", "  - apps/*", "overrides:", "  left-pad: 1.0.0")
      expect([parsed.packages, parsed.overrides]).toEqual([[{ glob: "apps/*", line: 2 }], [{ key: "left-pad", name: "left-pad", spec: "1.0.0", line: 4 }]])
      expect([yield* writtenIn({ "/repo/pnpm-workspace.yaml": text }), yield* writtenIn({})]).toEqual([{ file: "pnpm-workspace.yaml", text }, undefined])
    }))

  // tsc checks this, in pnpm check; at run time it always passes. The copy has every field a literal has, so it stands for both.
  it("only workspaceFile makes the file check takes: a literal or a copy with another text's parse is a type error", () => {
    const { text, ...others } = yaml("packages: [apps/*]")
    expectTypeOf({ ...others, text, read: readWorkspaceText("") }).not.toExtend<Parameters<typeof check>[1]["workspace"]>()
  })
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
