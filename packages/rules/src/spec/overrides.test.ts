import { describe, expect, it } from "@effect/vitest"
import type { Data } from "effect"
import { describeOverride, effectiveOverrides, Installed, installed, overriddenName, peerOverrides } from "./index.ts"
import type { Override } from "./index.ts"

const GIT = "git+ssh://git@example.com/org/standard.git"

describe("spec.overriddenName", () => {
  it("is the last segment after >, without an @<range> selector, scoped names included", () => {
    expect(["foo", "foo@1", "@s/x", "@s/x@^1", "a>b@2", "@s/p@1>@s/q@2", "x@>=1", "x@<2 || >3"].map(overriddenName)).toEqual([
      "foo",
      "foo",
      "@s/x",
      "@s/x",
      "b",
      "@s/q",
      "x",
      "x"
    ])
  })
})

describe("spec.effectiveOverrides", () => {
  const yaml = [{ key: "a", name: "a", spec: "4.0.0" }]

  it("package.json's resolutions and pnpm.overrides together, pnpm.overrides winning a key", () => {
    const manifest = { resolutions: { a: "1.0.0", b: "2.0.0" }, pnpm: { overrides: { a: "3.0.0" } } }
    expect(effectiveOverrides(manifest, yaml).map((override) => [override.key, override.spec])).toEqual([
      ["a", "3.0.0"],
      ["b", "2.0.0"]
    ])
  })

  it("pnpm-workspace.yaml's only when package.json holds none, as pnpm 10 applies them", () => {
    expect(effectiveOverrides({}, yaml)).toEqual(yaml)
    expect(effectiveOverrides({ pnpm: { overrides: {} } }, yaml)).toEqual(yaml)
    expect(effectiveOverrides({ resolutions: { b: "2.0.0" } }, yaml).map((override) => override.key)).toEqual(["b"])
  })
})

const override = (key: string, spec: string) => ({ key, name: overriddenName(key), spec })

const TAGGED = `${GIT}#v0.1.0&path:packages/rules`

/** Overrides as [key, spec] pairs, in the order they are written. */
type Pairs = ReadonlyArray<readonly [string, string]>

/** What pnpm installs for x, declared as 1.2.3 in app@1.0.0 unless told otherwise. */
const read = (pairs: Pairs, declared = "1.2.3", root: { name?: string; version?: string } = { name: "app", version: "1.0.0" }) =>
  installed(pairs.map(([key, spec]) => override(key, spec)), "x", declared, root)

/** What pnpm installs for x, declared as 0.4.0, when the root app has this version and the key gives 0.1.0. */
const readAt = (version: string, key = "app@^1>x") => read([[key, "0.1.0"]], "0.4.0", { name: "app", version })

const DECLARED = Installed.Declared()
const overridden = (spec: string) => Installed.Overridden({ spec })
const unknown = (reason: Data.TaggedEnum.Args<Installed<Override>, "Unknown">["reason"], applying: Pairs) =>
  Installed.Unknown({ reason, applying: applying.map(([key, spec]) => override(key, spec)) })

describe("spec.installed: one reading", () => {
  it("no override of the package leaves the declared spec; a plain one replaces it", () => {
    expect(read([])).toEqual(DECLARED)
    expect(read([["y", "2.0.0"]])).toEqual(DECLARED)
    expect(read([["x", "2.0.0"]])).toEqual(overridden("2.0.0"))
  })

  it("overrides that apply and agree by value give it, whatever their keys", () => {
    expect(read([["x@^1", "a"], ["x", "a"]])).toEqual(overridden("a"))
  })

  it("a selector that doesn't meet the declared version doesn't apply, as pnpm 10.32.1 skips it", () => {
    expect(read([["x@^2", "-"], ["x@1.2.3", "b"]])).toEqual(overridden("b"))
  })

  it("an empty selector is none, as pnpm 10.32.1 reads it", () => {
    expect(read([["x@", "b"]])).toEqual(overridden("b"))
  })

  it("a value that says the declared spec, or $x, keeps it", () => {
    expect(read([["x@1.2.3", "1.2.3"]])).toEqual(DECLARED)
    expect(read([["x", "$x"]])).toEqual(DECLARED)
    expect(read([["x", "$x"], ["x@^1", "1.2.3"]])).toEqual(DECLARED)
  })

  it("only the same text applies to a git spec, as pnpm 10.32.1 finds no range in it", () => {
    expect(read([["x@0.0.9", "a"], ["x@^0.1.0", "c"]], TAGGED)).toEqual(DECLARED)
    expect(read([["x@latest", "a"]], TAGGED)).toEqual(DECLARED)
    expect(read([[`x@${TAGGED}`, "d"]], TAGGED)).toEqual(overridden("d"))
  })

  it("nor to a dist-tag without a digit, or a spec with a protocol or a path, where pnpm 10.32.1 finds none either", () => {
    const tags = ["latest", "next-canary", "x_y", "vx-rc"]
    const sources = ["npm:x@0.1.0", "workspace:^", "file:../x", "link:../x", "catalog:", "org/x#v0.1.0", "https://example.com/x.tgz"]
    for (const spec of [...tags, ...sources]) {
      expect(read([["x", "0.1.0"], ["app>x@0.1.0", "-"]], spec)).toEqual(overridden("0.1.0"))
      expect(read([["x@>=0", "0.1.0"]], spec)).toEqual(DECLARED)
    }
  })

  it("a declared range takes a plain key or the same text", () => {
    expect(read([["x", "b"]], "^1.0.0")).toEqual(overridden("b"))
    expect(read([["x@^1.0.0", "b"]], "^1.0.0")).toEqual(overridden("b"))
    expect(read([["x@1.1.0-beta.1", "b"]], "1.1.0-beta.1")).toEqual(overridden("b"))
  })

  it("overrides under the root come before the others, as pnpm 10.32.1 reads the others only when none of them applies", () => {
    expect(read([["app>x", "b"], ["x", "c"]])).toEqual(overridden("b"))
    expect(read([["x", "c"], ["app>x", "b"]])).toEqual(overridden("b"))
    expect(read([["x@1.2.3", "c"], ["app@^1>x", "b"]])).toEqual(overridden("b"))
    expect(read([["app@^2>x", "b"], ["x", "c"]])).toEqual(overridden("c"))
    expect(read([["x@latest", "c"], ["app>x", "b"]])).toEqual(overridden("b"))
  })

  it("a parent> that is the root applies, as pnpm 10.32.1 matches it by name and version; another doesn't", () => {
    expect(read([["app>x", "b"]])).toEqual(overridden("b"))
    expect(read([["app@^1>x", "b"]])).toEqual(overridden("b"))
    expect(read([["other>x", "b"]])).toEqual(DECLARED)
    expect(read([["app@^2>x", "b"]])).toEqual(DECLARED)
    expect(read([["app@^1>x", "b"]], "1.2.3", { name: "app" })).toEqual(DECLARED)
    expect(read([["app>x", "b"]], "1.2.3", {})).toEqual(DECLARED)
  })

  it("a root version node-semver's strict parser can't read is in no parent's range, as pnpm 10.32.1 matches it; v1.0.0 it can", () => {
    const unread = ["=1.0.0", "=v1.0.0", "v=1.0.0", "vv1.0.0", "V1.0.0", "v 1.0.0", "1.0", "01.0.0", "1.0.9999999999999999", "", "latest"]
    for (const version of [...unread, "1.0.0-rc..1", `1.0.0+${"a".repeat(251)}`]) {
      expect(readAt(version)).toEqual(DECLARED)
      expect(readAt(version, "app@latest>x")).toEqual(DECLARED)
    }
    for (const version of ["v1.0.0", " 1.0.0 ", " v1.0.0 ", "1.0.0+b"]) {
      expect(readAt(version)).toEqual(overridden("0.1.0"))
    }
  })
})

describe("spec.installed: unknown", () => {
  it("overrides that apply with different values are several, in input order (pnpm 10.32.1 installs the last)", () => {
    expect(read([["x@^1", "a"], ["x@1.2.3", "b"]])).toEqual(unknown("several", [["x@^1", "a"], ["x@1.2.3", "b"]]))
    expect(read([["x@1.2.3", "b"], ["x@^1", "a"]])).toEqual(unknown("several", [["x@1.2.3", "b"], ["x@^1", "a"]]))
    expect(read([["x@1.2.3", "b"], ["x@^1", "-"]])).toEqual(unknown("several", [["x@1.2.3", "b"], ["x@^1", "-"]]))
    expect(read([["app>x", "b"], ["app@^1>x", "d"]])).toEqual(unknown("several", [["app>x", "b"], ["app@^1>x", "d"]]))
  })

  it("- from every override that applies is removed", () => {
    expect(read([["x@^1", "-"]])).toEqual(unknown("removed", [["x@^1", "-"]]))
    expect(read([["x", "-"], ["x@1", "-"]])).toEqual(unknown("removed", [["x", "-"], ["x@1", "-"]]))
  })

  it("another package's $spec is a reference", () => {
    expect(read([["x", "$y"]])).toEqual(unknown("reference", [["x", "$y"]]))
  })

  it("so is a catalog's, which pnpm 10.32.1 looks up before it applies the override, even to remove the package", () => {
    expect(read([["x", "catalog:"]])).toEqual(unknown("reference", [["x", "catalog:"]]))
    expect(read([["x@^1", "catalog:std"], ["x", "b"]])).toEqual(unknown("reference", [["x@^1", "catalog:std"]]))
    expect(read([["x", "catalog:"]], "catalog:")).toEqual(unknown("reference", [["x", "catalog:"]]))
    expect(read([["x@^2", "catalog:"]])).toEqual(DECLARED)
  })

  it("a selector check can't read is a selector it can't tell about", () => {
    for (const selector of ["01.2.3", "latest", "^=1.2.3", "v"]) {
      expect(read([[`x@${selector}`, "b"]])).toEqual(unknown("selector", [[`x@${selector}`, "b"]]))
    }
    expect(read([["x@latest", "b"]], "^0.4.0")).toEqual(unknown("selector", [["x@latest", "b"]]))
  })

  it("so is one beside a declared range or prerelease, which pnpm 10.32.1 intersects by node-semver's rules", () => {
    expect(read([["x@1.2.3", "b"]], "^1.0.0")).toEqual(unknown("selector", [["x@1.2.3", "b"]]))
    expect(read([["x@^1", "b"]], "1.1.0-beta.1")).toEqual(unknown("selector", [["x@^1", "b"]]))
  })

  it("and a root parent's range against a prerelease root, or one check can't read", () => {
    const beta = { name: "app", version: "1.1.0-beta.1" }
    expect(read([["app@^1>x", "b"]], "1.2.3", beta)).toEqual(unknown("selector", [["app@^1>x", "b"]]))
    expect(read([["app@latest>x", "b"]])).toEqual(unknown("selector", [["app@latest>x", "b"]]))
    expect(read([["app@^1>x@^2", "b"]], "1.2.3", beta)).toEqual(DECLARED)
    expect(read([["x", "c"], ["app@^1>x", "b"]], "1.2.3", beta)).toEqual(unknown("selector", [["app@^1>x", "b"]]))
    const long = { name: "app", version: "1.0.1000000000000000" }
    expect(read([["app@^1>x", "b"]], "1.2.3", long)).toEqual(unknown("selector", [["app@^1>x", "b"]]))
  })

  it("and one over 256 characters, which node-semver doesn't read (MAX_LENGTH)", () => {
    const long = `1.0.0+${"a".repeat(260)}`
    expect(read([[`app@${long}>x`, "0.0.0"]], "0.4.0")).toEqual(unknown("selector", [[`app@${long}>x`, "0.0.0"]]))
    expect(read([[`x@${long}`, "0.0.0"]], "1.0.0")).toEqual(unknown("selector", [[`x@${long}`, "0.0.0"]]))
    expect(read([[`app@1.0.0+${"a".repeat(250)}>x`, "b"]])).toEqual(overridden("b"))
    expect(read([[`app@1.0.0+${"a".repeat(251)}>x`, "b"]])).toEqual(unknown("selector", [[`app@1.0.0+${"a".repeat(251)}>x`, "b"]]))
  })

  it("but a declared range over 256 characters is valid in pnpm, which caps only versions, so a selector may apply", () => {
    const long = Array.from({ length: 40 }, (_, patch) => `0.4.${patch}`).join(" || ")
    expect(long).toHaveLength(386)
    expect(read([["x@^0.4", "0.4.0"]], long)).toEqual(unknown("selector", [["x@^0.4", "0.4.0"]]))
  })

  it("and one beside an exact declared version check can't read, such as one with a 16-digit part, which pnpm 10.32.1 reads", () => {
    const declared = "0.0.1000000000000000"
    const long = `${declared}-${"a".repeat(200)}+${"b".repeat(200)}`
    for (const spec of [declared, `=${declared}`, `${declared}+b`, long]) {
      expect(read([["x@>=0", "0.3.0"]], spec)).toEqual(unknown("selector", [["x@>=0", "0.3.0"]]))
    }
    expect(read([["x", "0.3.0"]], declared)).toEqual(overridden("0.3.0"))
    expect(read([[`x@${declared}`, "0.3.0"]], declared)).toEqual(overridden("0.3.0"))
  })

  it("and one beside any other declared spec check can't read, which pnpm 10.32.1 may read as a range and try under the root first", () => {
    const pairs = [["x", "0.1.0"], ["app>x@0.1.0", "-"]] as const
    for (const spec of ["^=0.1.0", "1+b", "^0.0.1000000000000000", "~1.1000000000000000.0", "+bx", "vvx", "next-11"]) {
      expect(read(pairs, spec)).toEqual(unknown("selector", [["app>x@0.1.0", "-"]]))
    }
  })

  it("a selector it can't tell about comes first, then a reference, and each names only its own overrides", () => {
    expect(read([["x", "$y"], ["x@latest", "b"], ["x@^1", "c"]])).toEqual(unknown("selector", [["x@latest", "b"]]))
    expect(read([["x", "$y"], ["x@^1", "c"]])).toEqual(unknown("reference", [["x", "$y"]]))
  })
})

/** Whether an override of x with this selector applies to x declared at that spec; "refused" when check can't tell. */
const applies = (declared: string, selector: string): boolean | "refused" =>
  Installed.$match(read([[`x@${selector}`, "9.9.9"]], declared), {
    Declared: () => false,
    Overridden: () => true,
    Unknown: () => "refused" as const
  })

describe("spec.installed: semver selectors", () => {
  it("a selector applies to an exact declared version that lies in its range", () => {
    const matching = ["1.2.3", "=1.2.3", "v1.2.3", "^1.0.0", "^1.2", "~1.2.0", "~1.2", "1.x", "1.2.x", "1", "*", "x", ">=1.2.3"]
    const more = [">1.2.2", "<1.3", "<=1.2", "1.0.0 - 1.2.3", "1 - 2", ">=1 <2", "^2 || ^1", ">= 1.2.0 < 1.3.0"]
    expect([...matching, ...more].filter((selector) => applies("1.2.3", selector) !== true)).toEqual([])
  })

  it("and not to one outside it, and one that isn't a valid range is refused", () => {
    const outside = ["1.2.4", "^1.2.4", "~1.1", "2.x", ">1.2.3", "<1.2.3", "<1.2", "<=1.1", "1.3.0 - 2", "^0.1.0", ">*"]
    const invalid = ["not-a-range", ">=", "1.2.3.4"]
    expect(outside.filter((selector) => applies("1.2.3", selector) !== false)).toEqual([])
    expect(invalid.filter((selector) => applies("1.2.3", selector) !== "refused")).toEqual([])
  })

  it("one check can read that doesn't hold the version doesn't apply, rather than being refused", () => {
    expect([applies("1.2.3", ">=2.0.0-rc.1"), applies("1.2.3", "^1.2.4 || <1"), applies("0.0.100000000000000", "^1")])
      .toEqual([false, false, false])
  })

  it("carets below 1.0.0 move only the leftmost non-zero part", () => {
    expect([applies("0.1.5", "^0.1.0"), applies("0.1.5", "^0.2.0"), applies("0.1.5", "^0.0"), applies("0.1.5", "^0")])
      .toEqual([true, false, false, true])
    expect([applies("0.0.3", "^0.0.3"), applies("0.0.4", "^0.0.3")]).toEqual([true, false])
  })
})

/** Whether check reads a selector as a range at all, rather than refuse it. */
const readable = (selector: string) => !Installed.$is("Unknown")(read([[`x@${selector}`, "9.9.9"]]))

/** The recorded answers are those of node-semver 7.7.4's validRange, which pnpm 10.32.1 bundles. */
describe("spec.installed: which selectors are ranges, against node-semver's answers", () => {
  it("reads the ranges node-semver does", () => {
    const simple = ["^1.0.0", "1.x", "1", "0", "*", "x", "X", "v*", "1.2.3", "v1.2.3", "=1.2.3", "= 1.2.3", "~ 1", "1.2.3+b"]
    const sets = [">=1 <2 || 3", "^1 ||", "||", "1 - 2", "v1 - v2", ">= 1.2.0 < 1.3.0", "<*", " ^1 ", "1.x.3", "1.2.3-rc.1.0"]
    expect([...simple, ...sets].filter((spec) => !readable(spec))).toEqual([])
  })

  it("refuses what node-semver gives no range for", () => {
    const specs = [`${GIT}#v1.0.0`, "workspace:*", "latest", "npm:x@1.0.0"]
    const numbers = ["01.2.3", "1.02", "00", "1.2.3-01", "1.2.3-rc.01", "1.2.3.4", "99999999999999999999.0.0", "V1.2.3"]
    const parts = ["v", "^", ">=", ".1", "1.", "1..2", "1-rc", "1.x-rc", "1.2.3-", "1.2.3-a..b", "1.2.3+b..c", "1.2.3,1.2.4"]
    const sets = ["> = 3", "1.2.3 - ", "1 -2", ">1 - 2", "1 - 2 - 3", "^1 1 - 2", "^1 || latest"]
    expect([...specs, ...numbers, ...parts, ...sets].filter(readable)).toEqual([])
  })

  it("refuses a few odd ones node-semver takes too, rather than misread them", () => {
    expect(["^=1.2.3", "+b"].filter(readable)).toEqual([])
  })
})

/** The keys of the overrides that may install x from app's peer range, beside a dev pin of 0.1.0 unless told otherwise. */
const throughPeer = (pairs: Pairs, peer = "^0.4.0", { declared = "0.1.0", installs = "0.1.0" } = {}) =>
  peerOverrides(pairs.map(([key, spec]) => override(key, spec)), "x", { declared, installs }, {
    name: "app",
    version: "1.0.0",
    peerDependencies: { x: peer }
  }).map(({ key }) => key)

/** What real pnpm 10.32.1 runs gave for a dev pin beside a peer range. */
describe("spec.peerOverrides", () => {
  it("names one that gives the peer range a value that is no range: pnpm 10.32.1 installs it, not the dev pin", () => {
    for (const spec of [TAGGED, "npm:x@0.3.0", "link:../x", "latest", "catalog:", "$y"]) {
      expect(throughPeer([["x@^0.4.0", spec]])).toEqual(["x@^0.4.0"])
      expect(throughPeer([["app@^1>x@^0.4.0", spec]])).toEqual(["app@^1>x@^0.4.0"])
    }
  })

  it("not one that gives it a range or a workspace: spec, or removes it, which leaves the dev pin", () => {
    expect(throughPeer([["x@^0.4.0", "0.3.0"], ["x@^0.4", "^0.2.0"]])).toEqual([])
    expect(throughPeer([["x@^0.4.0", "workspace:*"]])).toEqual([])
    expect(throughPeer([["x@^0.4.0", "-"]])).toEqual([])
  })

  it("nor one that says what the dev pin installs; $x is the pin as declared, whatever an override makes of it", () => {
    expect(throughPeer([["x", TAGGED]], "^0.4.0", { installs: TAGGED })).toEqual([])
    expect(throughPeer([["x@^0.4.0", "$x"]], "^0.4.0", { declared: TAGGED, installs: TAGGED })).toEqual([])
    expect(throughPeer([["x@^0.4.0", "$x"]], "^0.4.0", { installs: "0.3.0" })).toEqual([])
    expect(throughPeer([["x@^0.4.0", "$x"]], "^0.4.0", { declared: TAGGED, installs: "0.3.0" })).toEqual(["x@^0.4.0"])
  })

  it("one whose selector may meet the range counts; one for another parent, or beside a spec with no range, doesn't", () => {
    expect(throughPeer([["x@0.4.2", TAGGED]])).toEqual(["x@0.4.2"])
    expect(throughPeer([["other>x", TAGGED], ["app@^2>x", TAGGED], ["y", TAGGED]])).toEqual([])
    expect(throughPeer([["x@^0.4.0", TAGGED]], "workspace:*")).toEqual([])
  })

  it("one under the root that applies hides those without a parent; one check can't match hides none", () => {
    expect(throughPeer([["x@^0.4.0", TAGGED], ["app>x@^0.4.0", "0.3.0"]])).toEqual([])
    expect(throughPeer([["x@^0.4.0", TAGGED], ["app>x@9.9.9", "0.3.0"]])).toEqual(["x@^0.4.0"])
  })

  it("none beside an optionalDependencies pin, which wins over dependencies too, or without a peer range", () => {
    const pins = { declared: "0.1.0", installs: "0.1.0" }
    const [pin, peerDependencies, overrides] = [{ x: "0.1.0" }, { x: "^0.4.0" }, [override("x@^0.4.0", TAGGED)]]
    expect(peerOverrides(overrides, "x", pins, { dependencies: pin, peerDependencies })).toEqual(overrides)
    expect(peerOverrides(overrides, "x", pins, { optionalDependencies: pin, peerDependencies })).toEqual([])
    expect(peerOverrides(overrides, "x", pins, { devDependencies: pin })).toEqual([])
  })
})

/** The overrides a package.json gives, each as describeOverride names it. */
const describedIn = (manifest: object, text = JSON.stringify(manifest, null, 2)) =>
  effectiveOverrides(manifest, []).map(describeOverride(text, manifest))

describe("spec.describeOverride", () => {
  const pnpm = { overrides: { "x@1": "0.4.0" } }
  const resolutions = { "x@1": "0.5.0", x: "-" }

  it("names package.json's field and the line of the key in it, whichever field is written first", () => {
    expect(describedIn({ dependencies: { x: "1.2.3" }, pnpm, resolutions })).toEqual([
      `package.json:7 pnpm.overrides "x@1": "0.4.0"`,
      `package.json:12 resolutions "x": "-"`
    ])
    expect(describedIn({ resolutions, pnpm })).toEqual([
      `package.json:8 pnpm.overrides "x@1": "0.4.0"`,
      `package.json:4 resolutions "x": "-"`
    ])
  })

  it("leaves the line out when it can't find the key, as when it is written with an escape", () => {
    const escaped = String.raw`{ "resolutions": { "\u0078": "-" } }`
    expect(describedIn({ resolutions: { x: "-" } }, escaped)).toEqual([`package.json resolutions "x": "-"`])
  })

  it("names pnpm-workspace.yaml and the reader's line for one from there", () => {
    expect(describeOverride("{}", {})({ ...override("x", "2.0.0"), line: 3 })).toBe(`pnpm-workspace.yaml:3 "x": "2.0.0"`)
  })
})
