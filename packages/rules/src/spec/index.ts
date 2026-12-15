/**
 * Dependency specs as package.json writes them: what kind of source a spec names, the exact version it names if
 * any, and a git spec's ref. The pin check and the baseline growth check both read specs through this one parser, so
 * they can't disagree about what a spec says (R9).
 */

/** An exact semver version, with an optional prerelease and build: 1.2.3, 1.2.3-rc.1. */
const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u
/**
 * A git spec: git+<protocol>: and git: urls, an http(s) url to a .git repository (https://host/org/repo.git#v1.2.3),
 * a host shorthand, or org/repo. Any other http(s) url is a tarball.
 */
const GIT = /^(?:git\+[a-z]+:|git:|github:|gitlab:|bitbucket:|https?:\/\/[^#]+\.git(?:#|$)|[\w.-]+\/[\w.-]+(?:#|$))/u
/** A full commit sha: a short one can grow ambiguous, and a branch name moves. */
const COMMIT_SHA = /^[0-9a-f]{40}$/u
/** A release tag, v<semver>: #v1.2.3. */
const VERSION_TAG = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u

/**
 * - exact: "1.2.3", or an npm alias at an exact version ("npm:pkg@1.2.3");
 * - workspace: "workspace:…", the package linked from the same repo;
 * - local: "file:…" or "link:…", a path on disk;
 * - git: a git url (git+https://…, https://…/repo.git) or a host shorthand (github:org/repo, org/repo);
 * - range: anything else, such as "^1.2.0", "latest" or a tarball url.
 */
type SpecKind = "exact" | "workspace" | "local" | "git" | "range"

interface Spec {
  readonly kind: SpecKind
  /** The exact version the spec names: an exact or npm-alias version, an exact workspace version, or a v<semver> tag's. */
  readonly version?: string
  /**
   * A git spec's ref: the one part of its #fragment that isn't key:value, wherever it sits (#path:x&v1.2.3). A fragment
   * with two such parts, or with a semver: part, has none: pnpm installs the last bare part, or resolves the semver:
   * range, so a v<semver> part beside them can be a decoy.
   */
  readonly ref?: string
}

const exactOrRange = (version: string): Spec => (EXACT.test(version) ? { kind: "exact", version } : { kind: "range" })

const workspaceSpec = (range: string): Spec => (EXACT.test(range) ? { kind: "workspace", version: range } : { kind: "workspace" })

const gitSpec = (spec: string): Spec => {
  const hash = spec.indexOf("#")
  const parts = hash === -1 ? [] : spec.slice(hash + 1).split("&").filter((part) => part.length > 0)
  const bare = parts.filter((part) => !part.includes(":"))
  const ref = bare.length === 1 && !parts.some((part) => part.startsWith("semver:")) ? bare[0] : undefined
  if (ref === undefined) {
    return { kind: "git" }
  }
  return VERSION_TAG.test(ref) ? { kind: "git", ref, version: ref.slice(1) } : { kind: "git", ref }
}

/** What a package.json dependency spec names. */
export const parse = (spec: string): Spec => {
  if (spec.startsWith("workspace:")) {
    return workspaceSpec(spec.slice("workspace:".length))
  }
  if (spec.startsWith("npm:")) {
    return exactOrRange(spec.slice(spec.lastIndexOf("@") + 1))
  }
  if (spec.startsWith("file:") || spec.startsWith("link:")) {
    return { kind: "local" }
  }
  if (EXACT.test(spec)) {
    return { kind: "exact", version: spec }
  }
  return GIT.test(spec) ? gitSpec(spec) : { kind: "range" }
}

/** Whether a git ref is a full 40-character commit sha. */
export const isCommitSha = (ref: string): boolean => COMMIT_SHA.test(ref)

/** Whether a git ref is a v<semver> release tag. */
export const isVersionTag = (ref: string): boolean => VERSION_TAG.test(ref)

export { declarationsOf, describeOverride, effectiveOverrides, fromRecord, Installed, installed } from "./overrides.ts"
export { overriddenName, peerOverrides, splitUnsure } from "./overrides.ts"
export { aliasOffsets, TOO_DEEP, TOO_LONG, TOO_MANY_MERGED, workspace } from "./workspace.ts"
export { TOO_MANY_ORDERED } from "./workspace-parse.ts"
export type { Declaration, Override } from "./overrides.ts"
export type { UnreadableKind, Workspace } from "./workspace.ts"
