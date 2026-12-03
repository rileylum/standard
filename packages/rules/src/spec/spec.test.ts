import { describe, expect, it } from "@effect/vitest"
import { isCommitSha, isVersionTag, parse } from "./index.ts"

const SHA = "0123456789abcdef0123456789abcdef01234567"

describe("spec.parse", () => {
  it("an exact version, or an npm alias at one, is exact and names it", () => {
    expect(parse("0.1.0")).toEqual({ kind: "exact", version: "0.1.0" })
    expect(parse("1.2.3-rc.1")).toEqual({ kind: "exact", version: "1.2.3-rc.1" })
    expect(parse("npm:@standard/rules@0.1.0")).toEqual({ kind: "exact", version: "0.1.0" })
  })

  it("ranges, tags and an npm alias at a range name no version", () => {
    for (const spec of ["^1.2.0", "~1", "latest", ">=2", "*", "npm:@standard/rules@^0.1.0", "https://example.com/x.tgz"]) {
      expect(parse(spec)).toEqual({ kind: "range" })
    }
  })

  it("workspace: and local paths", () => {
    expect(parse("workspace:*")).toEqual({ kind: "workspace" })
    expect(parse("workspace:^1.0.0")).toEqual({ kind: "workspace" })
    expect(parse("workspace:0.1.0")).toEqual({ kind: "workspace", version: "0.1.0" })
    expect(parse("file:../standard/packages/rules")).toEqual({ kind: "local" })
    expect(parse("link:../standard/packages/rules")).toEqual({ kind: "local" })
  })

  it("a git spec's ref is the fragment part that isn't key:value, wherever it sits", () => {
    const repo = "git+ssh://git@example.com/org/standard.git"
    expect(parse(`${repo}#v0.1.0&path:packages/rules`)).toEqual({ kind: "git", ref: "v0.1.0", version: "0.1.0" })
    expect(parse(`${repo}#path:packages/rules&v0.1.0`)).toEqual({ kind: "git", ref: "v0.1.0", version: "0.1.0" })
    expect(parse(`${repo}#${SHA}`)).toEqual({ kind: "git", ref: SHA })
    expect(parse(`${repo}#path:packages/rules`)).toEqual({ kind: "git" })
    expect(parse(`${repo}#semver:^1.0.0`)).toEqual({ kind: "git" })
    expect(parse(repo)).toEqual({ kind: "git" })
    expect(parse("github:org/repo#main")).toEqual({ kind: "git", ref: "main" })
    expect(parse("org/repo#v1.0.0")).toEqual({ kind: "git", ref: "v1.0.0", version: "1.0.0" })
  })

  it("a fragment with two refs, or a semver: part beside a ref, names no ref: pnpm installs the last ref or the range", () => {
    for (const spec of ["git+https://h/o/r.git#v1.0.0&main", "git+https://h/o/r.git#v1.0.0&semver:*", "github:o/r#semver:^1&v1.0.0"]) {
      expect(parse(spec)).toEqual({ kind: "git" })
    }
  })

  it("an http(s) url to a .git repository is a git spec, as is git+https; any other https url is a tarball", () => {
    expect(parse("https://example.com/org/standard.git#v0.1.0")).toEqual({ kind: "git", ref: "v0.1.0", version: "0.1.0" })
    expect(parse("https://example.com/org/standard.git#v0.1.0&path:packages/rules")).toEqual({
      kind: "git",
      ref: "v0.1.0",
      version: "0.1.0"
    })
    expect(parse("git+https://example.com/org/standard.git#v0.1.0")).toEqual({ kind: "git", ref: "v0.1.0", version: "0.1.0" })
    expect(parse("http://example.com/org/standard.git")).toEqual({ kind: "git" })
    expect(parse(`https://example.com/org/standard.git#${SHA}`)).toEqual({ kind: "git", ref: SHA })
    expect(parse("https://example.com/org/standard.git#main")).toEqual({ kind: "git", ref: "main" })
    expect(parse("https://example.com/org/standard/-/archive/v0.1.0.tgz")).toEqual({ kind: "range" })
  })
})

describe("spec refs", () => {
  it("a commit sha is 40 hex characters; a release tag is v<semver>", () => {
    expect([SHA, "0123abc", "main"].map(isCommitSha)).toEqual([true, false, false])
    expect(["v0.1.0", "v1.2.3-rc.1", "0.1.0", "release-1"].map(isVersionTag)).toEqual([true, true, false, false])
  })
})
