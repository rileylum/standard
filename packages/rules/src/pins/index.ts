import { Effect, Schema } from "effect"
import type { Finding } from "../findings/index.ts"
import { Files, seenFiles } from "../platform/index.ts"
import type { FileError, Git, GitFailed } from "../platform/index.ts"
import { fromRecord, isCommitSha, isVersionTag, parse as parseSpec } from "../spec/index.ts"
import { TOO_DEEP, TOO_LONG, TOO_MANY_MERGED, TOO_MANY_ORDERED, workspace as readWorkspaceText } from "../spec/index.ts"
import type { Override, UnreadableKind, Workspace as WorkspaceRead } from "../spec/index.ts"

const ENGINE = "standard"
const SECTIONS = ["dependencies", "devDependencies", "optionalDependencies"] as const

/** A package.json under the root: its path relative to the root, its text (for line numbers) and its parsed content. */
export interface PackageJson {
  readonly file: string
  readonly text: string
  readonly json: Manifest
}

const Dependencies = Schema.Record(Schema.String, Schema.String)
/** The parts of a package.json pins reads, overrides included; other keys are ignored. */
const Manifest = Schema.Struct({
  dependencies: Schema.optionalKey(Dependencies),
  devDependencies: Schema.optionalKey(Dependencies),
  optionalDependencies: Schema.optionalKey(Dependencies),
  pnpm: Schema.optionalKey(Schema.Struct({ overrides: Schema.optionalKey(Dependencies) })),
  resolutions: Schema.optionalKey(Dependencies)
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
    : `${file}: ${where}: ${located.what}. Each dependency section maps a package name to a version string, e.g. "effect": "4.2.0".`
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

/** A pnpm-workspace.yaml as written: its name and its text, not parsed yet. */
interface WorkspaceText {
  readonly file: string
  readonly text: string
}

/**
 * The root's pnpm-workspace.yaml, where pnpm reads overrides too: its text, and what check reads from it, parsed once.
 * Only workspaceFile makes one, so read is always the parse of text. The private field sees to that: it makes a literal
 * a type error, and a copy with another text too, which a brand would let through.
 */
class WorkspaceFile {
  readonly file: string
  readonly text: string
  readonly #read: WorkspaceRead

  constructor(file: string, text: string) {
    this.file = file
    this.text = text
    this.#read = readWorkspaceText(text)
  }

  get read(): WorkspaceRead {
    return this.#read
  }
}
export type { WorkspaceFile }

/** The pnpm-workspace.yaml named file, with this text: the one place check parses the root's. */
export const workspaceFile = (file: string, text: string): WorkspaceFile => new WorkspaceFile(file, text)

const WORKSPACE = "pnpm-workspace.yaml"

/**
 * The pnpm-workspace.yaml at the root as written, if there is one; pnpm reads none deeper, and check reads none above the
 * root. workspaceFile parses it, later: that can take over a second, and the run can stop before it needs it.
 */
export const readWorkspace = (root: string): Effect.Effect<WorkspaceText | undefined, FileError, Files> =>
  Effect.gen(function*() {
    const files = yield* Files
    const path = `${root}/${WORKSPACE}`
    return (yield* files.exists(path)) ? { file: WORKSPACE, text: yield* files.read(path) } : undefined
  })

/**
 * A git spec is pinned only when its ref is a 40-character commit sha or a v<semver> tag (R4): a branch, a short sha,
 * any other tag, #semver:… or no ref at all can move.
 */
const gitPinned = (ref: string | undefined): boolean => ref !== undefined && (isCommitSha(ref) || isVersionTag(ref))

/** Exact versions, workspace:* (or an exact workspace: version), local paths, npm aliases at an exact version, and git commits or v<semver> tags. */
export const isPinned = (spec: string): boolean => {
  const parsed = parseSpec(spec)
  switch (parsed.kind) {
    case "exact":
    case "local":
      return true
    case "workspace":
      return spec === "workspace:*" || parsed.version !== undefined
    case "git":
      return gitPinned(parsed.ref)
    case "range":
      return false
  }
}

const escape = (text: string): string => text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)

/** The 1-based line of `"name": "spec"` in the text, if it can be found. */
const lineOf = (text: string, name: string, spec: string): number | undefined => {
  const entry = new RegExp(`"${escape(name)}"\\s*:\\s*"${escape(spec)}"`)
  const index = text.split("\n").findIndex((line) => entry.test(line))
  return index === -1 ? undefined : index + 1
}

/** A declared dependency, or an override, which pnpm installs in place of every matching dependency. */
interface Dependency {
  /** Where it's written: a dependency section, or an overrides field (pnpm.overrides, resolutions, overrides). */
  readonly section: string
  readonly name: string
  readonly spec: string
  /** An override's key as written, which may add an @<range> selector or a parent> path to the name. */
  readonly key?: string
  /** Its line, when the reader knows it; otherwise found by searching the JSON text. */
  readonly line?: number
}

/** How a dependency is written, for its messages: `declared as "^1" in devDependencies`, or an override's form. */
const said = (dep: Dependency): string =>
  dep.key === undefined
    ? `declared as "${dep.spec}" in ${dep.section}`
    : `overridden to "${dep.spec}" in ${dep.section}${dep.key === dep.name ? "" : ` (as ${dep.key})`}`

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
  const line = dep === undefined ? undefined : dep.line ?? lineOf(pkg.text, dep.key ?? dep.name, dep.spec)
  return line === undefined ? result : { ...result, line }
}

/** The standard itself, which the growth check reads its version from. */
const STANDARD = "@standard/rules"

/** How to pin the standard: only a release names the version the growth check reads, so a commit sha won't do. */
const STANDARD_FIX =
  `Pin ${STANDARD} to a release tag, e.g. "…/standard.git#v0.1.0&path:packages/rules", or an exact version such as "0.1.0"; not a commit, branch or local path.`

const unpinned = (pkg: PackageJson, dep: Dependency): Finding =>
  finding({
    pkg,
    dep,
    rule: "unpinned-dependency",
    message: `${dep.name} is ${said(dep)}, which is not an exact version.`,
    fix: dep.name === STANDARD
      ? STANDARD_FIX
      : `Pin ${dep.name} to the exact version you have installed (e.g. "1.2.3", no ^ or ~), or a git dependency to a v<semver> tag (#v1.2.3) or a full 40-character commit sha.`
  })

/**
 * Why a pinned @standard/rules spec still can't be read by the growth check, which needs the standard's version from
 * it (R9): a git commit isn't a version, and a local path names none. workspace: is how the standard's own repo uses
 * the package, and there the installed version is the one at hand.
 */
const standardUnreadable = (spec: string): string | undefined => {
  const parsed = parseSpec(spec)
  if (parsed.kind === "git" && gitPinned(parsed.ref) && parsed.version === undefined) {
    return "a commit, not a release tag"
  }
  return parsed.kind === "local" ? "a local path, which names no version" : undefined
}

const standardUnversioned = (pkg: PackageJson, dep: Dependency, why: string): Finding =>
  finding({
    pkg,
    dep,
    rule: "unpinned-dependency",
    message: `${STANDARD} is ${said(dep)}: ${why}. The standard must be pinned to a ` +
      "release, because the baseline growth check reads the standard's version from it.",
    fix: STANDARD_FIX
  })

/** The standard-specific finding for a dependency, if it is @standard/rules at a spec the growth check can't read. */
const standardFindings = (pkg: PackageJson, dep: Dependency): ReadonlyArray<Finding> => {
  const why = dep.name === STANDARD ? standardUnreadable(dep.spec) : undefined
  return why === undefined ? [] : [standardUnversioned(pkg, dep, why)]
}

const EFFECT_4 = /^4\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

const effectVersion = (pkg: PackageJson, dep: Dependency): Finding =>
  finding({
    pkg,
    dep,
    rule: "effect-version",
    message: `effect is ${said(dep)}; the standard needs an exact Effect 4.x version.`,
    fix: `Declare effect at an exact 4.x version (e.g. "4.2.0"), and move any Effect 3 code to the v4 APIs.`
  })

const typescriptVersion = (pkg: PackageJson, dep: Dependency | undefined, typescript: string): Finding =>
  finding({
    pkg,
    dep,
    rule: "typescript-version",
    message: dep === undefined
      ? `typescript is not declared in the root package.json; the standard needs it at exactly ${typescript}.`
      : `typescript is ${said(dep)}; the standard pins it at exactly ${typescript}.`,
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
    ...standardFindings(pkg, dep),
    ...(dep.name === "effect" && !EFFECT_4.test(dep.spec) ? [effectVersion(pkg, dep)] : [])
  ])

interface PinOptions {
  /** The TypeScript version this standard pins; the root package.json must declare exactly this. */
  readonly typescript: string
  /** The root's pnpm-workspace.yaml, whose overrides are checked too. */
  readonly workspace?: WorkspaceFile | undefined
}

const asDependencies = (section: string, overrides: ReadonlyArray<Override>): ReadonlyArray<Dependency> =>
  overrides.map(({ key, name, spec, line }) => (line === undefined ? { section, name, spec, key } : { section, name, spec, key, line }))

/**
 * An override is held to the rules a declared spec meets, and typescript's to the pinned version too, since it
 * replaces what the root declares. `-` (remove the dependency) and `$name` (the version the root declares, checked
 * there) install nothing new.
 */
const perOverride = (pkg: PackageJson, dep: Dependency, typescript: string): ReadonlyArray<Finding> => {
  if (dep.spec === "-" || dep.spec.startsWith("$")) {
    return []
  }
  return [
    ...(isPinned(dep.spec) ? [] : [unpinned(pkg, dep)]),
    ...standardFindings(pkg, dep),
    ...(dep.name === "effect" && !EFFECT_4.test(dep.spec) ? [effectVersion(pkg, dep)] : []),
    ...(dep.name === "typescript" && dep.spec !== typescript ? [typescriptVersion(pkg, dep, typescript)] : [])
  ]
}

type Unreadable = WorkspaceRead["unreadable"][number]

const unreadableOverride = (pkg: PackageJson, { line, text }: Unreadable): Finding => ({
  engine: ENGINE,
  rule: "unpinned-dependency",
  file: pkg.file,
  line,
  severity: "error",
  message: `check can't read this entry of ${pkg.file}'s overrides, so it can't tell what it installs: ${text}`,
  fix: `Write overrides: as a mapping of package names to version strings, as name: "1.2.3", pinned like any dependency.`
})

/** How to fix each kind of unreadable pnpm-workspace.yaml, for the file named file (mirrored in the rule's doc). */
const WORKSPACE_FIXES: Record<UnreadableKind, (file: string) => string> = {
  "parse": (file) => `Fix the YAML in ${file} at this line; it isn't valid, even if pnpm reads it.`,
  "not-mapping": (file) =>
    `Make ${file} one YAML mapping, with keys such as packages: and overrides:; pnpm refuses the file as it is too.`,
  "second-document": (file) =>
    `Keep ${file} to one YAML document: remove this --- and move what follows into the first; pnpm refuses the ` +
    `file as it is too.`,
  "duplicate-key": (file) =>
    `Write each key once in ${file} (1 and "1" are the same key); pnpm refuses the file as it is too.`,
  "alias-limit": (file) =>
    `Use fewer aliases and merge keys in ${file}, writing repeated values out (check follows at most 10 000, and ` +
    `nested ones multiply), and never merge a mapping into itself; pnpm reads the file, but check refuses it.`,
  "unnamed-key": (file) =>
    `Write each key of ${file} as a plain name, such as overrides:, not a list or mapping; pnpm turns such a key ` +
    `into text, but check can't tell which key it is.`,
  "not-globs": () => `Write packages: as a list of glob strings, as packages: [apps/*] or one - apps/* per line.`,
  "not-a-glob": () => `Write this entry as a glob string, such as apps/*, or remove it; pnpm refuses the file as it is too.`
}

/**
 * How to fix a pnpm-workspace.yaml past one of check's limits, by the reason it gives: its kind's fix would call valid
 * YAML invalid, or name another limit (mirrored in the rule's doc too).
 */
const LIMIT_FIXES: ReadonlyMap<string | undefined, (file: string) => string> = new Map([
  [TOO_LONG, (file: string) =>
    `Keep ${file} to 1 000 000 characters at most; pnpm reads longer files, but check refuses them as too costly to read.`],
  [TOO_DEEP, (file: string) =>
    `Nest the lists and mappings in ${file} less deep, a few hundred levels at most; they are nested deeper than check ` +
    `reads. It refuses more than 1 000 flow lists and mappings open at once, and can run out of stack at fewer levels, ` +
    `depending on where it runs. pnpm reads deeper files, about 1 650 to 2 250 levels depending on how they are written, ` +
    `and then runs out of stack too (flow lists at about 1 650).`],
  [TOO_MANY_ORDERED, (file: string) =>
    `Keep the ordered maps in ${file} to 10 000 entries in total, or write them as plain mappings; pnpm reads the file, ` +
    `but check refuses it as too costly to read.`],
  [TOO_MANY_MERGED, (file: string) =>
    `Merge smaller mappings in ${file}, or merge them in fewer places, so merge keys bring in at most 1 000 000 keys; ` +
    `pnpm reads the file, but check refuses it as too costly to read.`]
])

/**
 * standard:unreadable-workspace (an error): a pnpm-workspace.yaml check can't read, so it can't tell which folders are
 * packages or what the file overrides; or only its packages:, and then its overrides are read and checked all the same.
 * The fix depends on why.
 */
const unreadableWorkspace = (pkg: PackageJson, { line, scope, reason, kind }: Unreadable): Finding => ({
  engine: ENGINE,
  rule: "unreadable-workspace",
  file: pkg.file,
  line,
  severity: "error",
  message: `check can't read ${pkg.file} here, so it can't tell which folders are packages` +
    `${scope === "packages" ? "" : " or what the file overrides"}: ${reason ?? ""}`,
  fix: (LIMIT_FIXES.get(reason) ?? WORKSPACE_FIXES[kind ?? "parse"])(pkg.file)
})

const unreadableFinding = (pkg: PackageJson, entry: Unreadable): Finding =>
  entry.scope === "entry" ? unreadableOverride(pkg, entry) : unreadableWorkspace(pkg, entry)

/**
 * Every override pnpm reads from the root (R18): package.json's pnpm.overrides and resolutions, and the root
 * pnpm-workspace.yaml's overrides, whichever pnpm applies; entries the YAML reader can't read fail closed, and so
 * does a file it can't read (standard:unreadable-workspace).
 */
const overrideFindings = (root: PackageJson | undefined, options: PinOptions): ReadonlyArray<Finding> => {
  const fromJson = root === undefined ? [] : [
    ...asDependencies("pnpm.overrides", fromRecord(root.json.pnpm?.overrides)),
    ...asDependencies("resolutions", fromRecord(root.json.resolutions))
  ].flatMap((dep) => perOverride(root, dep, options.typescript))
  if (options.workspace === undefined) {
    return fromJson
  }
  const yaml: PackageJson = { file: options.workspace.file, text: options.workspace.text, json: {} }
  const { overrides, unreadable } = options.workspace.read
  return [
    ...fromJson,
    ...asDependencies("overrides", overrides).flatMap((dep) => perOverride(yaml, dep, options.typescript)),
    ...unreadable.map((entry) => unreadableFinding(yaml, entry))
  ]
}

/**
 * standard:unpinned-dependency for every dependency, devDependency and optionalDependency that isn't pinned,
 * standard:effect-version wherever effect isn't an exact 4.x version, and standard:typescript-version when the root
 * package.json (file "package.json") doesn't declare typescript at exactly options.typescript. The root's overrides
 * are held to the same rules. A root pnpm-workspace.yaml check can't read, or whose packages: isn't a list of globs
 * (or has an entry that isn't one), is standard:unreadable-workspace.
 */
export const check = (packageJsons: ReadonlyArray<PackageJson>, options: PinOptions): ReadonlyArray<Finding> => {
  const root = packageJsons.find((pkg) => pkg.file === "package.json")
  return [
    ...packageJsons.flatMap(perPackage),
    ...rootTypescript(root, options.typescript),
    ...overrideFindings(root, options)
  ]
}
