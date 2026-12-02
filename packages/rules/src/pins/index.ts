import { Effect, Schema } from "effect"
import type { Finding } from "../findings/index.ts"
import { Files, seenFiles } from "../platform/index.ts"
import type { FileError, Git, GitFailed } from "../platform/index.ts"

const ENGINE = "standard"
const SECTIONS = ["dependencies", "devDependencies", "optionalDependencies"] as const
type Section = (typeof SECTIONS)[number]

/** A package.json under the root: its path relative to the root, its text (for line numbers) and its parsed content. */
export interface PackageJson {
  readonly file: string
  readonly text: string
  readonly json: Manifest
}

const Dependencies = Schema.Record(Schema.String, Schema.String)
/** The parts of a package.json pins reads; other keys are ignored. */
const Manifest = Schema.Struct({
  dependencies: Schema.optionalKey(Dependencies),
  devDependencies: Schema.optionalKey(Dependencies),
  optionalDependencies: Schema.optionalKey(Dependencies)
})
type Manifest = typeof Manifest.Type
const decodeManifest = Schema.decodeUnknownEffect(Schema.fromJsonString(Manifest))

/** A package.json that isn't JSON, or whose dependency sections aren't name → string maps. */
export class PackageJsonInvalid extends Schema.TaggedError<PackageJsonInvalid>()("PackageJsonInvalid", {
  file: Schema.String,
  message: Schema.String
}) {}

/** There is no package.json at the root; check stops (exit 2), since its dependencies and entry points live there. */
export class PackageJsonMissing extends Schema.TaggedError<PackageJsonMissing>()("PackageJsonMissing", {
  root: Schema.String
}) {}

/** Schema's message for a package.json, said as what's wrong in the file and how to fix it. */
const readable = (file: string, message: string): string => {
  if (message === "Expected a valid JSON string") {
    return `${file} is not valid JSON. Fix its syntax (a trailing comma or a missing quote is the usual cause).`
  }
  const located = /^(?<what>[\s\S]*?)\n\s+at (?<at>\[.*\])$/u.exec(message)?.groups
  const where = [...(located?.at ?? "").matchAll(/\["((?:[^"\\]|\\.)*)"\]/gu)].map((match) => match[1] ?? "").join(".")
  return located?.what === undefined || where === ""
    ? `${file}: ${message}`
    : `${file}: ${where}: ${located.what}. Each dependency section maps a package name to a version string, e.g. "effect": "4.1.7".`
}

/** Parses one package.json's text. */
export const parse = (file: string, text: string): Effect.Effect<PackageJson, PackageJsonInvalid> =>
  decodeManifest(text).pipe(
    Effect.map((json) => ({ file, text, json })),
    Effect.mapError((error) => new PackageJsonInvalid({ file, message: readable(file, error.message) }))
  )

const isManifest = (path: string): boolean =>
  (path === "package.json" || path.endsWith("/package.json")) && !path.split("/").includes("node_modules")

/**
 * Every package.json git sees under the root (tracked, or untracked and not ignored), root first. No package.json at
 * the root is PackageJsonMissing.
 */
export const read = (
  root: string
): Effect.Effect<ReadonlyArray<PackageJson>, PackageJsonInvalid | PackageJsonMissing | GitFailed | FileError, Git | Files> =>
  Effect.gen(function*() {
    const files = yield* Files
    if (!(yield* files.exists(`${root}/package.json`))) {
      return yield* new PackageJsonMissing({ root })
    }
    const paths = (yield* seenFiles(root)).filter(isManifest)
    const present: Array<string> = []
    for (const path of paths) {
      if (yield* files.exists(`${root}/${path}`)) {
        present.push(path)
      }
    }
    present.sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b))
    return yield* Effect.forEach(present, (path) =>
      files.read(`${root}/${path}`).pipe(Effect.flatMap((text) => parse(path, text))))
  })

const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const GIT = /^(?:git\+[a-z]+:|git:|github:|gitlab:|bitbucket:|[\w.-]+\/[\w.-]+(?:#|$))/

/** A full commit sha: a short one can grow ambiguous, and a branch name moves. */
const COMMIT_SHA = /^[0-9a-f]{40}$/u
/** A release tag, v<semver>: #v1.2.3. */
const VERSION_TAG = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u

/** The ref a git spec's fragment names (#<ref>&path:…), if any: the one fragment part that isn't key:value. */
const gitRef = (spec: string): string | undefined => {
  const hash = spec.indexOf("#")
  return hash === -1 ? undefined : spec.slice(hash + 1).split("&").find((part) => part.length > 0 && !part.includes(":"))
}

/**
 * A git spec is pinned only when its ref is a 40-character commit sha or a v<semver> tag (R4): a branch, a short sha,
 * any other tag, #semver:… or no ref at all can move.
 */
const gitPinned = (spec: string): boolean => {
  const ref = gitRef(spec)
  return ref !== undefined && (COMMIT_SHA.test(ref) || VERSION_TAG.test(ref))
}

/** The standard itself, which the growth check reads its version from. */
const STANDARD = "@standard/rules"

/** Exact versions, workspace:* (or an exact workspace: version), local paths, npm aliases at an exact version, and git commits or v<semver> tags. */
export const isPinned = (spec: string): boolean => {
  if (spec.startsWith("workspace:")) {
    return spec === "workspace:*" || EXACT.test(spec.slice("workspace:".length))
  }
  if (spec.startsWith("npm:")) {
    return EXACT.test(spec.slice(spec.lastIndexOf("@") + 1))
  }
  return EXACT.test(spec) || spec.startsWith("file:") || spec.startsWith("link:") || (GIT.test(spec) && gitPinned(spec))
}

const escape = (text: string): string => text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)

/** The 1-based line of `"name": "spec"` in the text, if it can be found. */
const lineOf = (text: string, name: string, spec: string): number | undefined => {
  const entry = new RegExp(`"${escape(name)}"\\s*:\\s*"${escape(spec)}"`)
  const index = text.split("\n").findIndex((line) => entry.test(line))
  return index === -1 ? undefined : index + 1
}

interface Dependency {
  readonly section: Section
  readonly name: string
  readonly spec: string
}

const dependencies = (pkg: PackageJson): ReadonlyArray<Dependency> =>
  SECTIONS.flatMap((section) =>
    Object.entries(pkg.json[section] ?? {}).map(([name, spec]) => ({ section, name, spec }))
  )

interface Problem {
  readonly pkg: PackageJson
  readonly dep: Dependency | undefined
  readonly rule: string
  readonly message: string
  readonly fix: string
}

const finding = ({ pkg, dep, rule, message, fix }: Problem): Finding => {
  const result: Finding = { engine: ENGINE, rule, file: pkg.file, severity: "error", message, fix }
  const line = dep === undefined ? undefined : lineOf(pkg.text, dep.name, dep.spec)
  return line === undefined ? result : { ...result, line }
}

const unpinned = (pkg: PackageJson, dep: Dependency): Finding =>
  finding({
    pkg,
    dep,
    rule: "unpinned-dependency",
    message: `${dep.name} is declared as "${dep.spec}" in ${dep.section}, which is not an exact version.`,
    fix: `Pin ${dep.name} to the exact version you have installed (e.g. "1.2.3", no ^ or ~), or a git dependency to a v<semver> tag (#v1.2.3) or a full 40-character commit sha.`
  })

/** @standard/rules as a git dependency must name a release tag: the growth check reads the standard's version from it. */
const standardUntagged = (pkg: PackageJson, dep: Dependency): Finding =>
  finding({
    pkg,
    dep,
    rule: "unpinned-dependency",
    message: `${STANDARD} is declared as "${dep.spec}" in ${dep.section}; the standard must be pinned to a release tag, ` +
      "because the baseline growth check reads the standard's version from it.",
    fix: `Pin ${STANDARD} to a release tag, e.g. "…/standard.git#v0.1.0&path:packages/rules", not a commit or branch.`
  })

const isUntaggedStandard = (dep: Dependency): boolean =>
  dep.name === STANDARD && GIT.test(dep.spec) && gitPinned(dep.spec) && !VERSION_TAG.test(gitRef(dep.spec) ?? "")

const EFFECT_4 = /^4\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

const effectVersion = (pkg: PackageJson, dep: Dependency): Finding =>
  finding({
    pkg,
    dep,
    rule: "effect-version",
    message: `effect is declared as "${dep.spec}" in ${dep.section}; the standard needs an exact Effect 4.x version.`,
    fix: `Declare effect at an exact 4.x version (e.g. "4.1.7"), and move any Effect 3 code to the v4 APIs.`
  })

const typescriptVersion = (pkg: PackageJson, dep: Dependency | undefined, typescript: string): Finding =>
  finding({
    pkg,
    dep,
    rule: "typescript-version",
    message: dep === undefined
      ? `typescript is not declared in the root package.json; the standard needs it at exactly ${typescript}.`
      : `typescript is declared as "${dep.spec}" in ${dep.section}; the standard pins it at exactly ${typescript}.`,
    fix: `Declare "typescript": "${typescript}" in the root package.json's devDependencies: the Effect diagnostics use the project's own TypeScript, so it must be the version the standard was tested with.`
  })

const rootTypescript = (root: PackageJson | undefined, typescript: string): ReadonlyArray<Finding> => {
  const fallback: PackageJson = { file: "package.json", text: "", json: {} }
  const declared = root === undefined
    ? []
    : dependencies(root).filter((dep) => dep.name === "typescript" && dep.section !== "optionalDependencies")
  if (declared.length === 0) {
    return [typescriptVersion(root ?? fallback, undefined, typescript)]
  }
  return declared
    .filter((dep) => dep.spec !== typescript)
    .map((dep) => typescriptVersion(root ?? fallback, dep, typescript))
}

const perPackage = (pkg: PackageJson): ReadonlyArray<Finding> =>
  dependencies(pkg).flatMap((dep) => [
    ...(isPinned(dep.spec) ? [] : [unpinned(pkg, dep)]),
    ...(isUntaggedStandard(dep) ? [standardUntagged(pkg, dep)] : []),
    ...(dep.name === "effect" && !EFFECT_4.test(dep.spec) ? [effectVersion(pkg, dep)] : [])
  ])

interface PinOptions {
  /** The TypeScript version this standard pins; the root package.json must declare exactly this. */
  readonly typescript: string
}

/**
 * standard:unpinned-dependency for every dependency, devDependency and optionalDependency that isn't pinned,
 * standard:effect-version wherever effect isn't an exact 4.x version, and standard:typescript-version when the root
 * package.json (file "package.json") doesn't declare typescript at exactly options.typescript.
 */
export const check = (packageJsons: ReadonlyArray<PackageJson>, options: PinOptions): ReadonlyArray<Finding> => [
  ...packageJsons.flatMap(perPackage),
  ...rootTypescript(packageJsons.find((pkg) => pkg.file === "package.json"), options.typescript)
]
