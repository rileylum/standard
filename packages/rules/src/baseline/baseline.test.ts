import { describe, expect, it } from "@effect/vitest"
import { Effect, Option, Schema } from "effect"
import type { Finding } from "../findings/index.ts"
import { filesLayer, gitLayer } from "../platform/testing/index.ts"
import { apply, BASELINE_FILE, baselinable, BaseVersionUnknown, BaseWorkspaceUnreadable, decode, empty } from "./index.ts"
import { encode, growth, isNewSince, noneNew, read, readAt, save, slack, standardVersionAt, unexplained, write } from "./index.ts"
import type { Baseline } from "./index.ts"

const maxLines = (file: string, line: number): Finding => ({
  engine: "oxlint",
  rule: "eslint/max-lines",
  file,
  line,
  col: 1,
  severity: "error",
  message: "File has too many lines."
})

const floating: Finding = {
  engine: "effect",
  rule: "floatingEffect",
  file: "src/billing/a.ts",
  line: 2,
  col: 1,
  severity: "error",
  message: "This Effect value is neither yielded nor used in an assignment."
}

const baseline = (counts: Baseline["counts"]): Baseline => ({ version: 1, counts })

const MAX_LINES = "oxlint:eslint/max-lines"

describe("apply", () => {
  it("reports every finding of a pair whose count rose, and a pair the baseline lacks", () => {
    const findings = [maxLines("a.ts", 1), maxLines("a.ts", 2), maxLines("a.ts", 3), maxLines("b.ts", 1)]
    expect(apply(findings, baseline({ [MAX_LINES]: { "a.ts": 2 } }))).toEqual(findings)
  })

  it("drops a pair at or below its count", () => {
    const findings = [maxLines("a.ts", 1), maxLines("a.ts", 2)]
    expect(apply(findings, baseline({ [MAX_LINES]: { "a.ts": 2 } }))).toEqual([])
    expect(apply(findings.slice(1), baseline({ [MAX_LINES]: { "a.ts": 2 } }))).toEqual([])
  })

  it("still reports an Effect error that has a baseline entry", () => {
    expect(apply([floating], baseline({ "effect:floatingEffect": { "src/billing/a.ts": 1 } }))).toEqual([floating])
  })

  it("never baselines ts:*, standard:* or Effect errors; Effect warnings can be", () => {
    expect(baselinable({ engine: "ts", severity: "error" })).toBe(false)
    expect(baselinable({ engine: "standard", severity: "error" })).toBe(false)
    expect(baselinable({ engine: "effect", severity: "error" })).toBe(false)
    expect(baselinable({ engine: "effect", severity: "warning" })).toBe(true)
    expect(baselinable({ engine: "oxlint", severity: "error" })).toBe(true)
    expect(baselinable({ engine: "fallow", severity: "warning" })).toBe(true)
  })
})

describe("slack (R21)", () => {
  it("names each pair the baseline allows more of than the findings have, a pair with none found too", () => {
    const counts = baseline({ [MAX_LINES]: { "a.ts": 2, "b.ts": 1, "c.ts": 1 } })
    expect(slack([maxLines("a.ts", 1), maxLines("c.ts", 1)], counts)).toEqual([
      { rule: MAX_LINES, file: "a.ts", allowed: 2, found: 1 },
      { rule: MAX_LINES, file: "b.ts", allowed: 1, found: 0 }
    ])
  })

  it("is empty when every count is used, or exceeded", () => {
    const counts = baseline({ [MAX_LINES]: { "a.ts": 1 } })
    expect(slack([maxLines("a.ts", 1)], counts)).toEqual([])
    expect(slack([maxLines("a.ts", 1), maxLines("a.ts", 2)], counts)).toEqual([])
  })
})

const ROOT = "/repo"
const LEGACY_ADR = "docs/adr/legacy-big-files.md"
/** A project whose only file is the ADR the worked example names. */
const withAdr = filesLayer({ [`${ROOT}/${LEGACY_ADR}`]: "# Legacy big files\n" })

describe("save", () => {
  it.effect("counts per (rule, file), and leaves out what can't be baselined", () =>
    Effect.gen(function*() {
      const saved = yield* save([maxLines("a.ts", 1), maxLines("a.ts", 2), maxLines("b.ts", 1), floating])
      expect(saved).toEqual(baseline({ [MAX_LINES]: { "a.ts": 2, "b.ts": 1 } }))
    }).pipe(Effect.provide(filesLayer({}))))

  it.effect("saving after a fix removes the entry", () =>
    Effect.gen(function*() {
      expect(yield* save([])).toEqual(empty)
      const previous = baseline({ [MAX_LINES]: { "a.ts": 2, "b.ts": 1 } })
      expect(yield* save([maxLines("a.ts", 1)], { previous })).toEqual(baseline({ [MAX_LINES]: { "a.ts": 1 } }))
    }).pipe(Effect.provide(filesLayer({}))))

  it.effect("with rule, replaces only that rule's counts, and records its ADR", () =>
    Effect.gen(function*() {
      const previous = baseline({ [MAX_LINES]: { "a.ts": 2 }, "fallow:unused-export": { "c.ts": 1 } })
      const findings = [maxLines("b.ts", 1), { ...maxLines("d.ts", 1), engine: "fallow", rule: "unused-export" }]
      expect(yield* save(findings, { rule: MAX_LINES, adr: LEGACY_ADR, root: ROOT, previous })).toEqual({
        ...baseline({ "fallow:unused-export": { "c.ts": 1 }, [MAX_LINES]: { "b.ts": 1 } }),
        adrs: { [MAX_LINES]: LEGACY_ADR }
      })
      // A rule with no findings left leaves the baseline, its ADR with it.
      expect(yield* save([], { rule: MAX_LINES, adr: LEGACY_ADR, root: ROOT, previous })).toEqual(
        baseline({ "fallow:unused-export": { "c.ts": 1 } })
      )
    }).pipe(Effect.provide(withAdr)))

  it.effect("with rule but no adr fails AdrRequired", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(save([maxLines("a.ts", 1)], { rule: MAX_LINES, root: ROOT }))
      expect(error._tag).toBe("AdrRequired")
      expect(error.message).toContain(`--save-baseline --rule ${MAX_LINES} needs --adr docs/adr/<name>.md`)
    }).pipe(Effect.provide(withAdr)))

  it.effect("an ADR that doesn't exist, or lies outside the root, fails AdrMissing", () =>
    Effect.gen(function*() {
      for (const adr of ["docs/adr/nope.md", "../elsewhere/docs/adr/x.md", "/elsewhere/x.md", "docs/adr/linked.md"]) {
        const error = yield* Effect.flip(save([maxLines("a.ts", 1)], { rule: MAX_LINES, adr, root: ROOT }))
        expect(error._tag).toBe("AdrMissing")
        expect(error.message).toContain(adr)
      }
      // Absolute, inside the root, is recorded relative to it; any name or extension will do.
      const saved = yield* save([maxLines("a.ts", 1)], { rule: MAX_LINES, adr: `${ROOT}/${LEGACY_ADR}`, root: ROOT })
      expect(saved.adrs).toEqual({ [MAX_LINES]: LEGACY_ADR })
    }).pipe(Effect.provide(filesLayer(
      { [`${ROOT}/${LEGACY_ADR}`]: "# x\n", [`${ROOT}/docs/adr/linked.md`]: "# x\n", "/elsewhere/x.md": "# x\n", "/elsewhere/docs/adr/x.md": "# x\n", "/elsewhere/linked.md": "# x\n" },
      { [`${ROOT}/docs/adr/linked.md`]: "/elsewhere/linked.md" }
    ))))

  it.effect("an ADR path that names a folder fails AdrMissing: the ADR is a file", () =>
    Effect.gen(function*() {
      for (const adr of ["docs/adr", `${ROOT}/docs`]) {
        const error = yield* Effect.flip(save([maxLines("a.ts", 1)], { rule: MAX_LINES, adr, root: ROOT }))
        expect(error._tag).toBe("AdrMissing")
        expect(error.message).toContain(`--adr ${adr} isn't a file`)
      }
    }).pipe(Effect.provide(withAdr)))

  it.effect("a full save keeps the ADRs of the rules that remain and drops the rest", () =>
    Effect.gen(function*() {
      const previous: Baseline = {
        ...baseline({ [MAX_LINES]: { "a.ts": 2 }, "fallow:unused-export": { "c.ts": 1 } }),
        adrs: { [MAX_LINES]: LEGACY_ADR, "fallow:unused-export": "docs/adr/exports.md" }
      }
      expect(yield* save([maxLines("a.ts", 1)], { previous })).toEqual({
        ...baseline({ [MAX_LINES]: { "a.ts": 1 } }),
        adrs: { [MAX_LINES]: LEGACY_ADR }
      })
    }).pipe(Effect.provide(filesLayer({}))))

  it.effect("is refused under --affected", () =>
    Effect.gen(function*() {
      expect((yield* Effect.flip(save([maxLines("a.ts", 1)], { scoped: true })))._tag).toBe("SaveRefused")
    }).pipe(Effect.provide(filesLayer({}))))
})

describe("unexplained", () => {
  it("a rule with counts and no ADR gives exactly one warning naming it", () => {
    const found = unexplained({ version: 1, counts: { "oxlint:eslint/curly": { "a.ts": 1 } } }, () => true)
    const warning = { engine: "standard", rule: "baseline-unexplained", file: BASELINE_FILE, severity: "warning" }
    expect(found).toEqual([expect.objectContaining(warning)])
    expect(found[0]?.message).toContain("oxlint:eslint/curly")
    expect(found[0]?.fix).toBe("re-save it with --save-baseline --rule oxlint:eslint/curly --adr docs/adr/<name>.md")
  })

  it("a recorded ADR that exists explains its rule; one that doesn't exist doesn't", () => {
    const explained: Baseline = { ...baseline({ [MAX_LINES]: { "a.ts": 2, "b.ts": 1 } }), adrs: { [MAX_LINES]: LEGACY_ADR } }
    expect(unexplained(explained, (adr) => adr === LEGACY_ADR)).toEqual([])
    const missing = unexplained(explained, () => false)
    const message = `${MAX_LINES} has 3 baselined findings, but its ADR ${LEGACY_ADR} doesn't exist.`
    expect(missing.map((finding) => finding.message)).toEqual([message])
  })
})

const notNew = () => false

describe("growth", () => {
  it("a count of 2 at the base and 3 now gives one baseline-growth", () => {
    const found = growth(baseline({ [MAX_LINES]: { "a.ts": 3 } }), baseline({ [MAX_LINES]: { "a.ts": 2 } }), notNew)
    const message = `${BASELINE_FILE} allows 3 ${MAX_LINES} in a.ts, up from 2 at the base ref.`
    expect(found).toEqual([{ engine: "standard", rule: "baseline-growth", file: BASELINE_FILE, severity: "error", message }])
  })

  it("equal or lower counts give nothing", () => {
    const base = baseline({ [MAX_LINES]: { "a.ts": 2, "b.ts": 1 } })
    expect(growth(baseline({ [MAX_LINES]: { "a.ts": 2 } }), base, notNew)).toEqual([])
  })

  it("a pair new to an existing rule key is growth", () => {
    const found = growth(baseline({ [MAX_LINES]: { "a.ts": 1, "b.ts": 1 } }), baseline({ [MAX_LINES]: { "a.ts": 1 } }), notNew)
    expect(found.map((finding) => finding.message)).toEqual([`${BASELINE_FILE} allows 1 ${MAX_LINES} in b.ts, up from 0 at the base ref.`])
  })

  it("a rule key the base lacks is growth unless the rule is new", () => {
    const current = baseline({ [MAX_LINES]: { "a.ts": 1 } })
    expect(growth(current, empty, notNew)).toHaveLength(1)
    expect(growth(current, empty, () => true)).toEqual([])
  })

  it("a new rule's existing key may rise too", () => {
    expect(growth(baseline({ [MAX_LINES]: { "a.ts": 5 } }), baseline({ [MAX_LINES]: { "a.ts": 2 } }), () => true)).toEqual([])
  })

  describe("with isNewSince and the base's standard version", () => {
    const catalog = new Map([[MAX_LINES, { since: "0.2.0" }], ["oxlint:eslint/complexity", { since: "0.1.0" }]])
    const current = baseline({ [MAX_LINES]: { "a.ts": 1 } })

    it("a new key for a rule with since 0.2.0, base on #v0.1.0 → no finding", () => {
      expect(growth(current, empty, isNewSince(catalog, Option.some("0.1.0")))).toEqual([])
    })

    it("the same key with the base already on #v0.2.0 → one baseline-growth", () => {
      expect(growth(current, empty, isNewSince(catalog, Option.some("0.2.0")))).toHaveLength(1)
    })

    it("a new key and no dependency at the base → no finding", () => {
      expect(growth(current, empty, isNewSince(catalog, Option.none()))).toEqual([])
    })

    it("compares versions numerically, and an unknown rule is never new", () => {
      expect(isNewSince(new Map([["x:y", { since: "0.10.0" }]]), Option.some("0.9.0"))("x:y")).toBe(true)
      expect(isNewSince(catalog, Option.some("0.1.0"))("oxlint:eslint/complexity")).toBe(false)
      expect(isNewSince(catalog, Option.some("0.1.0"))("oxlint:unknown")).toBe(false)
    })
  })
})

/** standardVersionAt over a package.json and a pnpm-workspace.yaml at ref, each none when undefined. */
const atWith = (packageJson: string | undefined, workspace: string | undefined) => {
  const files = new Map([["package.json", packageJson], ["pnpm-workspace.yaml", workspace]])
  return standardVersionAt("/repo", "base", "0.3.0").pipe(
    Effect.provide(gitLayer({
      show: (root, ref, path) =>
        Effect.succeed(root === "/repo" && ref === "base" ? Option.fromNullishOr(files.get(path)) : Option.none())
    }))
  )
}

const at = (packageJson: string | undefined) => atWith(packageJson, undefined)

const consumer = (spec: string, field = "devDependencies") =>
  JSON.stringify({ name: "app", [field]: { "@standard/rules": spec } })

const REPO = "git+ssh://git@example.invalid/standard.git"
const TAG = (version: string) => `${REPO}#v${version}&path:packages/rules`

describe("standardVersionAt: overrides (R18)", () => {
  const declared = { name: "app", devDependencies: { "@standard/rules": TAG("0.1.0") } }

  it.effect("an override pnpm applies gives the version it names, not the declared spec's", () =>
    Effect.gen(function*() {
      const yaml = `overrides:\n  "@standard/rules": "${TAG("0.2.0")}"\n`
      expect(yield* atWith(JSON.stringify(declared), yaml)).toEqual(Option.some("0.2.0"))
      const pnpm = { ...declared, pnpm: { overrides: { "@standard/rules": "npm:@standard/rules@0.4.0" } } }
      expect(yield* atWith(JSON.stringify(pnpm), yaml)).toEqual(Option.some("0.4.0"))
      const resolutions = { ...declared, resolutions: { "@standard/rules": "0.5.0" } }
      expect(yield* atWith(JSON.stringify(resolutions), undefined)).toEqual(Option.some("0.5.0"))
      // Written in flow style, as pnpm reads it.
      const flow = `overrides: { "@standard/rules": "${TAG("0.2.0")}" }\n`
      expect(yield* atWith(JSON.stringify(declared), flow)).toEqual(Option.some("0.2.0"))
    }))

  it.effect("an override pnpm doesn't apply, or under a parent, leaves the declared spec; a branch gives installed", () =>
    Effect.gen(function*() {
      const shadowed = { ...declared, pnpm: { overrides: { effect: "4.1.7" } } }
      const yaml = `overrides:\n  "@standard/rules": "${TAG("0.2.0")}"\n  "a>@standard/rules": "${TAG("0.9.0")}"\n`
      expect(yield* atWith(JSON.stringify(shadowed), yaml)).toEqual(Option.some("0.1.0"))
      const under = `overrides:\n  "a>@standard/rules": "${TAG("0.9.0")}"\n`
      expect(yield* atWith(JSON.stringify(declared), under)).toEqual(Option.some("0.1.0"))
      const branch = `overrides:\n  "@standard/rules": "git+ssh://git@example.invalid/standard.git#main"\n`
      expect(yield* atWith(JSON.stringify(declared), branch)).toEqual(Option.some("0.3.0"))
    }))

  it.effect("a version-qualified override applies only when pnpm would: never beside a git spec, and to an exact one in range", () =>
    Effect.gen(function*() {
      const decoy = { ...declared, pnpm: { overrides: { "@standard/rules@0.0.9": "0.0.9" } } }
      expect(yield* atWith(JSON.stringify(decoy), undefined)).toEqual(Option.some("0.1.0"))
      expect(isNewSince(new Map([["oxlint:x", { since: "0.1.0" }]]), yield* atWith(JSON.stringify(decoy), undefined))("oxlint:x"))
        .toBe(false)
      const inRange = pinned({ "@standard/rules@^0.1.0": "0.2.0", "@standard/rules@0.0.9": "0.0.9" })
      expect(yield* atWith(inRange, undefined)).toEqual(Option.some("0.2.0"))
    }))

  it.effect("a pnpm-workspace.yaml check can't read there fails at its line; one with a bad packages: alone gives the override's", () =>
    Effect.gen(function*() {
      const override = `overrides:\n  "@standard/rules": "${TAG("0.2.0")}"\n`
      const error = yield* Effect.flip(atWith(consumer(TAG("0.1.0")), `# the apps\npackages: [apps/*]# note\n${override}`))
      expect(error).toBeInstanceOf(BaseWorkspaceUnreadable)
      expect(error).toMatchObject({ line: 2, reason: "Comments must be separated from other tokens by white space characters" })
      expect(yield* atWith(consumer(TAG("0.1.0")), `packages: apps/*\n${override}`)).toEqual(Option.some("0.2.0"))
    }))
})

const RULES = "@standard/rules"

/** A package.json that declares the standard at 0.1.0, with these fields, written over several lines. */
const pretty = (fields: object) => JSON.stringify({ name: "app", devDependencies: { [RULES]: "0.1.0" }, ...fields }, null, 2)
const pinned = (overrides: object) => pretty({ pnpm: { overrides } })

/** Why standardVersionAt doesn't know the version, and what it names. */
const unknownAt = (packageJson: string, workspace?: string) =>
  Effect.flip(atWith(packageJson, workspace)).pipe(Effect.filterOrFail(Schema.is(BaseVersionUnknown)))

describe("standardVersionAt: overrides and declarations, as pnpm 10.32.1 reads them", () => {
  it.effect("overrides that apply with different values are several, each named at its file and line", () =>
    Effect.gen(function*() {
      const several = yield* unknownAt(pinned({ effect: "4.1.7", [`${RULES}@^0.1`]: "-", [RULES]: "0.4.0" }))
      expect([several.reason, ...several.applying]).toEqual([
        "several",
        `package.json:9 pnpm.overrides "@standard/rules@^0.1": "-"`,
        `package.json:10 pnpm.overrides "@standard/rules": "0.4.0"`
      ])
      const yaml = `overrides:\n  "${RULES}@0.1.0": 0.2.0\n  effect: 4.1.7\n  "${RULES}": 0.4.0\n`
      const { applying, reason } = yield* unknownAt(pretty({}), yaml)
      expect([reason, ...applying]).toEqual([
        "several",
        `pnpm-workspace.yaml:2 "@standard/rules@0.1.0": "0.2.0"`,
        `pnpm-workspace.yaml:4 "@standard/rules": "0.4.0"`
      ])
    }))

  it.effect("so is the version unknown when they remove it, can't be matched, or the fields declare different specs", () =>
    Effect.gen(function*() {
      expect((yield* unknownAt(pinned({ [RULES]: "-" }))).reason).toBe("removed")
      const declaredAt = (spec: string, overrides: object) => unknownAt(pretty({ devDependencies: { [RULES]: spec }, pnpm: { overrides } }))
      expect((yield* declaredAt("^0.1.0", { [`${RULES}@0.1.2`]: "0.2.0" })).reason).toBe("selector")
      expect((yield* declaredAt("^=0.1.0", { [RULES]: "0.1.0", [`app>${RULES}@0.1.0`]: "-" })).reason).toBe("selector")
      const { applying, reason } = yield* unknownAt(pretty({ optionalDependencies: { [RULES]: "0.2.0" } }))
      expect([reason, ...applying]).toEqual(["declarations", `devDependencies "0.1.0"`, `optionalDependencies "0.2.0"`])
      expect(yield* at(pretty({ optionalDependencies: { [RULES]: "0.1.0" } }))).toEqual(Option.some("0.1.0"))
    }))

  it.effect("pnpm.overrides beats resolutions on a key both name, and an override under the root itself counts", () =>
    Effect.gen(function*() {
      const both = { resolutions: { [RULES]: "0.5.0" }, pnpm: { overrides: { [RULES]: "0.4.0" } } }
      expect(yield* at(pretty(both))).toEqual(Option.some("0.4.0"))
      expect(yield* at(pinned({ [`app>${RULES}`]: "0.4.0" }))).toEqual(Option.some("0.4.0"))
      const unread = { version: "=1.0.0", devDependencies: { [RULES]: "0.4.0" }, pnpm: { overrides: { [`app@^1>${RULES}`]: "0.1.0" } } }
      expect(yield* at(pretty(unread))).toEqual(Option.some("0.4.0"))
    }))

  it.effect("a peerDependencies range gives way to another field's spec, unless an override may be installed from it", () =>
    Effect.gen(function*() {
      const beside = (peer: string, overrides = {}) => pretty({ peerDependencies: { [RULES]: peer }, pnpm: { overrides } })
      expect(yield* at(beside("^0.1.0"))).toEqual(Option.some("0.1.0"))
      expect(yield* at(beside("^0.4.0", { [RULES]: TAG("0.4.0") }))).toEqual(Option.some("0.4.0"))
      const { applying, reason } = yield* unknownAt(beside("^0.4.0", { [`${RULES}@^0.4.0`]: TAG("0.4.0") }))
      const override = `package.json:11 pnpm.overrides "${RULES}@^0.4.0": "${TAG("0.4.0")}"`
      expect([reason, ...applying]).toEqual(["declarations", `devDependencies "0.1.0"`, `peerDependencies "^0.4.0"`, override])
      const differing = { optionalDependencies: { [RULES]: "0.2.0" }, peerDependencies: { [RULES]: "^0.1.0" } }
      expect((yield* unknownAt(pretty(differing))).applying).toEqual([`devDependencies "0.1.0"`, `optionalDependencies "0.2.0"`])
      expect(yield* at(consumer("0.1.0", "peerDependencies"))).toEqual(Option.some("0.1.0"))
    }))
})

/** The warning's fix for these overrides at the base, when the root's own version is a prerelease. */
const fixAtRc = (overrides: object) =>
  Effect.map(unknownAt(pretty({ version: "1.0.0-rc.1", pnpm: { overrides } })), (error) => noneNew(error).fix)

describe("noneNew", () => {
  it.each([
    ["several", "with different values: <a>; <b>. pnpm picks one by an order check doesn't guess. Give them one value"],
    ["selector", `apply to its declared spec "^0.4.0": <a>; <b>. Drop the selector from the key, or declare the standard as`],
    ["reference", "takes its spec from another package or a catalog: <a>; <b>. Write the version itself, in its own PR"],
    ["removed", "from the root: <a>; <b>. Another package or install may still run the standard there, so check can't tell its " +
      "version. If the removal is on purpose, this warning stays while the base removes the standard, and growth is still checked " +
      "with no rule counted as new. While the base removes the standard, an upgrade that adds a rule's counts can't pass, so " +
      "restore the standard at the base first. If"],
    ["declarations", "in more than one field with different specs: <a>; <b>. pnpm applies overrides to each; declare the"]
  ] as const)("for %s names what it found at the base and how to settle it", (reason, says) => {
    const { fix, message } = noneNew(new BaseVersionUnknown({ reason, declared: "^0.4.0", applying: ["<a>", "<b>"] }))
    expect(fix).toContain(says)
    expect(fix).toMatch(/, in its own PR, then .* reported as growth, that PR comes first\.$/u)
    expect(message).toBe("baseline growth checked with no rule counted as new: the base doesn't say which standard pnpm installs")
  })

  it.effect("for a range on the root as parent, names the root's version and says to drop that range, not to declare a tag", () =>
    Effect.gen(function*() {
      const parent = `version "1.0.0-rc.1" is in the range these overrides of ${RULES} give their parent: ` +
        `package.json:9 pnpm.overrides "app@^1>${RULES}": "0.4.0". Drop that range, so the key starts "app>${RULES}" ` +
        "(check reads a key's ranges, and versions, up to 256 characters, node-semver's limit for a version), in its own PR"
      const alone = yield* fixAtRc({ [`app@^1>${RULES}`]: "0.4.0" })
      expect(alone).toContain(parent)
      expect(alone).not.toContain("declare")
      const both = yield* fixAtRc({ [`app@^1>${RULES}`]: "0.4.0", [`app>${RULES}@latest`]: "0.4.0" })
      expect(both).toContain(`"0.1.0": package.json:10 pnpm.overrides "app>${RULES}@latest": "0.4.0". Drop the selector`)
      expect(both).toContain(parent)
    }))
})

describe("standardVersionAt", () => {
  it.effect("a v<semver> tag anywhere in a git spec's fragment gives that version, as the pin check reads it (F5)", () =>
    Effect.gen(function*() {
      expect(yield* at(consumer(TAG("0.1.0")))).toEqual(Option.some("0.1.0"))
      expect(yield* at(consumer(`${REPO}#v0.2.0`, "dependencies"))).toEqual(Option.some("0.2.0"))
      // A plain https url to the .git repository.
      expect(yield* at(consumer("https://example.invalid/org/standard.git#v0.2.0&path:packages/rules"))).toEqual(Option.some("0.2.0"))
      expect(yield* at(consumer(`${REPO}#path:packages/rules&v0.1.0`))).toEqual(Option.some("0.1.0"))
      expect(yield* at(consumer(TAG("0.2.0-rc.1")))).toEqual(Option.some("0.2.0"))
    }))

  it.effect("an exact version, or an npm alias at one, gives that version (R9), and the package itself its own at ref", () =>
    Effect.gen(function*() {
      expect(yield* at(consumer("0.1.0"))).toEqual(Option.some("0.1.0"))
      expect(yield* at(consumer("npm:@standard/rules@0.2.0"))).toEqual(Option.some("0.2.0"))
      expect(yield* at(JSON.stringify({ name: "@standard/rules", version: "0.1.0" }))).toEqual(Option.some("0.1.0"))
    }))

  it.effect("any other spec gives the installed version", () =>
    Effect.gen(function*() {
      expect(yield* at(consumer("workspace:*"))).toEqual(Option.some("0.3.0"))
      expect(yield* at(consumer("git+ssh://git@example.invalid/standard.git#4f2a9c1"))).toEqual(Option.some("0.3.0"))
    }))

  it.effect("no dependency, or no package.json at ref, gives none; an unreadable one is BaselineInvalid", () =>
    Effect.gen(function*() {
      expect(yield* at(JSON.stringify({ name: "app", dependencies: { effect: "4.1.7" } }))).toEqual(Option.none())
      expect(yield* at(undefined)).toEqual(Option.none())
      expect((yield* Effect.flip(at("{ nope")))._tag).toBe("BaselineInvalid")
    }))
})

const shown = (text: string | undefined) =>
  gitLayer({
    show: (_root, ref, path) =>
      Effect.succeed(ref === "base" && path === BASELINE_FILE ? Option.fromNullishOr(text) : Option.none())
  })

describe("the baseline file", () => {
  const stored = baseline({ [MAX_LINES]: { "b.ts": 1, "a.ts": 2 } })

  it.effect("reads the base's file through Git.show; no file there is empty", () =>
    Effect.gen(function*() {
      expect(yield* readAt("/repo", "base").pipe(Effect.provide(shown(encode(stored))))).toEqual(stored)
      expect(yield* readAt("/repo", "base").pipe(Effect.provide(shown(undefined)))).toEqual(empty)
      const error = yield* Effect.flip(readAt("/repo", "base").pipe(Effect.provide(shown('{"version":2,"counts":{}}'))))
      expect(error._tag).toBe("BaselineInvalid")
    }))

  it.effect("writes sorted JSON that reads back the same; no file reads as empty", () =>
    Effect.gen(function*() {
      expect(yield* read("/repo")).toEqual(empty)
      yield* write("/repo", stored)
      expect(yield* read("/repo")).toEqual(stored)
      expect(encode(stored)).toBe(
        `{\n  "version": 1,\n  "counts": {\n    "${MAX_LINES}": {\n      "a.ts": 2,\n      "b.ts": 1\n    }\n  }\n}\n`
      )
    }).pipe(Effect.provide(filesLayer({}))))

  it.effect("the worked example round-trips through encode and read; decode reads the same text", () =>
    Effect.gen(function*() {
      const counts = { [MAX_LINES]: { "src/legacy/big.ts": 1 } }
      const example: Baseline = { version: 1, counts, adrs: { [MAX_LINES]: LEGACY_ADR } }
      yield* write("/repo", example)
      expect(yield* read("/repo")).toEqual(example)
      expect(yield* decode(BASELINE_FILE, encode(example))).toEqual(example)
      expect(encode(example)).toBe(
        `{\n  "version": 1,\n  "counts": {\n    "${MAX_LINES}": {\n      "src/legacy/big.ts": 1\n    }\n  },\n` +
          `  "adrs": {\n    "${MAX_LINES}": "${LEGACY_ADR}"\n  }\n}\n`
      )
      // No adrs key at all when no rule has one.
      expect(encode({ ...example, adrs: {} })).not.toContain("adrs")
      const error = yield* Effect.flip(decode(BASELINE_FILE, '{"version":1,"counts":{},"adrs":{"x:y":1}}'))
      expect(error._tag).toBe("BaselineInvalid")
    }).pipe(Effect.provide(filesLayer({}))))

  it.effect("a zero or negative count is BaselineInvalid", () =>
    Effect.gen(function*() {
      expect((yield* Effect.flip(read("/repo")))._tag).toBe("BaselineInvalid")
    }).pipe(Effect.provide(filesLayer({ [`/repo/${BASELINE_FILE}`]: '{"version":1,"counts":{"x:y":{"a.ts":0}}}' }))))
})
