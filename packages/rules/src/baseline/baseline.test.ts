import { describe, expect, it } from "@effect/vitest"
import { Effect, Option } from "effect"
import type { Finding } from "../findings/index.ts"
import { filesLayer, gitLayer } from "../platform/testing/index.ts"
import {
  apply,
  BASELINE_FILE,
  baselinable,
  empty,
  encode,
  growth,
  isNewSince,
  read,
  readAt,
  save,
  slack,
  standardVersionAt,
  write
} from "./index.ts"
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

describe("save", () => {
  it.effect("counts per (rule, file), and leaves out what can't be baselined", () =>
    Effect.gen(function*() {
      const saved = yield* save([maxLines("a.ts", 1), maxLines("a.ts", 2), maxLines("b.ts", 1), floating])
      expect(saved).toEqual(baseline({ [MAX_LINES]: { "a.ts": 2, "b.ts": 1 } }))
    }))

  it.effect("saving after a fix removes the entry", () =>
    Effect.gen(function*() {
      expect(yield* save([])).toEqual(empty)
      const previous = baseline({ [MAX_LINES]: { "a.ts": 2, "b.ts": 1 } })
      expect(yield* save([maxLines("a.ts", 1)], { previous })).toEqual(baseline({ [MAX_LINES]: { "a.ts": 1 } }))
    }))

  it.effect("with rule, replaces only that rule's counts", () =>
    Effect.gen(function*() {
      const previous = baseline({
        [MAX_LINES]: { "a.ts": 2 },
        "fallow:unused-export": { "c.ts": 1 }
      })
      const findings = [maxLines("b.ts", 1), { ...maxLines("d.ts", 1), engine: "fallow", rule: "unused-export" }]
      expect(yield* save(findings, { rule: MAX_LINES, previous })).toEqual(baseline({
        "fallow:unused-export": { "c.ts": 1 },
        [MAX_LINES]: { "b.ts": 1 }
      }))
      expect(yield* save([], { rule: MAX_LINES, previous })).toEqual(baseline({ "fallow:unused-export": { "c.ts": 1 } }))
    }))

  it.effect("is refused under --affected", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(save([maxLines("a.ts", 1)], { scoped: true }))
      expect(error._tag).toBe("SaveRefused")
    }))
})

const notNew = () => false

describe("growth", () => {
  it("a count of 2 at the base and 3 now gives one baseline-growth", () => {
    const found = growth(baseline({ [MAX_LINES]: { "a.ts": 3 } }), baseline({ [MAX_LINES]: { "a.ts": 2 } }), notNew)
    expect(found).toEqual([{
      engine: "standard",
      rule: "baseline-growth",
      file: BASELINE_FILE,
      severity: "error",
      message: `${BASELINE_FILE} allows 3 ${MAX_LINES} in a.ts, up from 2 at the base ref.`
    }])
  })

  it("equal or lower counts give nothing", () => {
    const base = baseline({ [MAX_LINES]: { "a.ts": 2, "b.ts": 1 } })
    expect(growth(baseline({ [MAX_LINES]: { "a.ts": 2 } }), base, notNew)).toEqual([])
  })

  it("a pair new to an existing rule key is growth", () => {
    const found = growth(baseline({ [MAX_LINES]: { "a.ts": 1, "b.ts": 1 } }), baseline({ [MAX_LINES]: { "a.ts": 1 } }), notNew)
    expect(found.map((finding) => finding.message)).toEqual([
      `${BASELINE_FILE} allows 1 ${MAX_LINES} in b.ts, up from 0 at the base ref.`
    ])
  })

  it("a rule key the base lacks is growth unless the rule is new", () => {
    const current = baseline({ [MAX_LINES]: { "a.ts": 1 } })
    expect(growth(current, empty, notNew)).toHaveLength(1)
    expect(growth(current, empty, () => true)).toEqual([])
  })

  it("a new rule's existing key may rise too", () => {
    const found = growth(baseline({ [MAX_LINES]: { "a.ts": 5 } }), baseline({ [MAX_LINES]: { "a.ts": 2 } }), () => true)
    expect(found).toEqual([])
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

const at = (packageJson: string | undefined) =>
  standardVersionAt("/repo", "base", "0.3.0").pipe(
    Effect.provide(gitLayer({
      show: (root, ref, path) =>
        Effect.succeed(
          root === "/repo" && ref === "base" && path === "package.json" ? Option.fromNullishOr(packageJson) : Option.none()
        )
    }))
  )

const consumer = (spec: string, field = "devDependencies") =>
  JSON.stringify({ name: "app", [field]: { "@standard/rules": spec } })

/** standardVersionAt over a package.json and a pnpm-workspace.yaml at ref. */
const atWith = (packageJson: string, workspace: string | undefined) =>
  standardVersionAt("/repo", "base", "0.3.0").pipe(
    Effect.provide(gitLayer({
      show: (_root, ref, path) =>
        Effect.succeed(
          ref !== "base"
            ? Option.none()
            : path === "package.json"
            ? Option.some(packageJson)
            : path === "pnpm-workspace.yaml"
            ? Option.fromNullishOr(workspace)
            : Option.none()
        )
    }))
  )

const TAG = (version: string) => `git+ssh://git@example.invalid/standard.git#v${version}&path:packages/rules`

describe("standardVersionAt: overrides (R18)", () => {
  it.effect("an override pnpm applies gives the version it names, not the declared spec's", () =>
    Effect.gen(function*() {
      const declared = { name: "app", devDependencies: { "@standard/rules": TAG("0.1.0") } }
      const yaml = `overrides:\n  "@standard/rules": "${TAG("0.2.0")}"\n`
      expect(yield* atWith(JSON.stringify(declared), yaml)).toEqual(Option.some("0.2.0"))
      const pnpm = { ...declared, pnpm: { overrides: { "@standard/rules": "npm:@standard/rules@0.4.0" } } }
      expect(yield* atWith(JSON.stringify(pnpm), yaml)).toEqual(Option.some("0.4.0"))
      const resolutions = { ...declared, resolutions: { "@standard/rules": "0.5.0" } }
      expect(yield* atWith(JSON.stringify(resolutions), undefined)).toEqual(Option.some("0.5.0"))
    }))

  it.effect("an override pnpm doesn't apply, or under a parent, leaves the declared spec; a branch gives installed", () =>
    Effect.gen(function*() {
      const declared = { name: "app", devDependencies: { "@standard/rules": TAG("0.1.0") } }
      const shadowed = { ...declared, pnpm: { overrides: { effect: "4.1.7" } } }
      const yaml = `overrides:\n  "@standard/rules": "${TAG("0.2.0")}"\n  "a>@standard/rules": "${TAG("0.9.0")}"\n`
      expect(yield* atWith(JSON.stringify(shadowed), yaml)).toEqual(Option.some("0.1.0"))
      expect(yield* atWith(JSON.stringify(declared), `overrides:\n  "a>@standard/rules": "${TAG("0.9.0")}"\n`)).toEqual(
        Option.some("0.1.0")
      )
      const branch = `overrides:\n  "@standard/rules": "git+ssh://git@example.invalid/standard.git#main"\n`
      expect(yield* atWith(JSON.stringify(declared), branch)).toEqual(Option.some("0.3.0"))
    }))

  it.effect("a version-qualified override applies only when pnpm would: never beside a git spec, and to an exact one in range", () =>
    Effect.gen(function*() {
      const declared = { name: "app", devDependencies: { "@standard/rules": TAG("0.1.0") } }
      const decoy = { ...declared, pnpm: { overrides: { "@standard/rules@0.0.9": "0.0.9" } } }
      expect(yield* atWith(JSON.stringify(decoy), undefined)).toEqual(Option.some("0.1.0"))
      expect(isNewSince(new Map([["oxlint:x", { since: "0.1.0" }]]), yield* atWith(JSON.stringify(decoy), undefined))("oxlint:x"))
        .toBe(false)
      const exact = { name: "app", devDependencies: { "@standard/rules": "0.1.0" } }
      const inRange = { ...exact, pnpm: { overrides: { "@standard/rules@^0.1.0": "0.2.0", "@standard/rules@0.0.9": "0.0.9" } } }
      expect(yield* atWith(JSON.stringify(inRange), undefined)).toEqual(Option.some("0.2.0"))
    }))
})

describe("standardVersionAt", () => {
  it.effect("a #vX.Y.Z git spec gives that version, with or without &path:", () =>
    Effect.gen(function*() {
      expect(yield* at(consumer("git+ssh://git@example.invalid/standard.git#v0.1.0&path:packages/rules"))).toEqual(
        Option.some("0.1.0")
      )
      expect(yield* at(consumer("git+ssh://git@example.invalid/standard.git#v0.2.0", "dependencies"))).toEqual(
        Option.some("0.2.0")
      )
    }))

  it.effect("a v<semver> tag anywhere in the fragment gives that version, as the pin check reads it (F5)", () =>
    Effect.gen(function*() {
      expect(yield* at(consumer("git+ssh://git@example.invalid/standard.git#path:packages/rules&v0.1.0"))).toEqual(
        Option.some("0.1.0")
      )
      expect(yield* at(consumer("git+ssh://git@example.invalid/standard.git#v0.2.0-rc.1&path:packages/rules"))).toEqual(
        Option.some("0.2.0")
      )
    }))

  it.effect("a plain https url to the .git repository at a v<semver> tag gives that version", () =>
    Effect.gen(function*() {
      expect(yield* at(consumer("https://example.invalid/org/standard.git#v0.2.0&path:packages/rules"))).toEqual(
        Option.some("0.2.0")
      )
    }))

  it.effect("an exact version, or an npm alias at one, gives that version (R9)", () =>
    Effect.gen(function*() {
      expect(yield* at(consumer("0.1.0"))).toEqual(Option.some("0.1.0"))
      expect(yield* at(consumer("npm:@standard/rules@0.2.0"))).toEqual(Option.some("0.2.0"))
    }))

  it.effect("the package itself gives its own version at ref", () =>
    Effect.gen(function*() {
      expect(yield* at(JSON.stringify({ name: "@standard/rules", version: "0.1.0" }))).toEqual(Option.some("0.1.0"))
    }))

  it.effect("any other spec gives the installed version", () =>
    Effect.gen(function*() {
      expect(yield* at(consumer("workspace:*"))).toEqual(Option.some("0.3.0"))
      expect(yield* at(consumer("git+ssh://git@example.invalid/standard.git#4f2a9c1"))).toEqual(Option.some("0.3.0"))
    }))

  it.effect("no dependency, or no package.json at ref, gives none", () =>
    Effect.gen(function*() {
      expect(yield* at(JSON.stringify({ name: "app", dependencies: { effect: "4.1.7" } }))).toEqual(Option.none())
      expect(yield* at(undefined)).toEqual(Option.none())
    }))

  it.effect("an unreadable package.json is BaselineInvalid", () =>
    Effect.gen(function*() {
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

  it.effect("a zero or negative count is BaselineInvalid", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(read("/repo"))
      expect(error._tag).toBe("BaselineInvalid")
    }).pipe(Effect.provide(filesLayer({ [`/repo/${BASELINE_FILE}`]: '{"version":1,"counts":{"x:y":{"a.ts":0}}}' }))))
})
