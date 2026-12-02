/**
 * Readies a release of @standard/rules (design P9). Run from anywhere inside the repo:
 *
 *   pnpm release <version>        e.g. pnpm release 0.1.0   (node packages/rules/scripts/release.ts <version>)
 *
 * It refuses (exit 1) when the tree is dirty, the tag already exists, packages/rules/package.json carries another
 * version, packages/rules/CHANGELOG.md (which ships with the package) is missing or has no "## <version>" section,
 * or that section leaves out a rule whose doc says
 * `since: <version>`. Then it runs the gates (pnpm test, pnpm test:real, pnpm check) and, when all pass, prints the
 * git tag command. It never tags or pushes. A usage error exits 2. git and pnpm run through platform's Process.
 */
import { Console, Effect, Schema } from "effect"
import { Files, layer, Process } from "../src/platform/index.ts"

const GATES = ["test", "test:real", "check"] as const
const VERSION = /^\d+\.\d+\.\d+$/u
const RULE_DOCS = "packages/rules/docs/rules"
/** The changelog, inside the package so that installing a release installs it too. */
const CHANGELOG = "packages/rules/CHANGELOG.md"

/** A reason not to release; the script prints it and exits 1. */
class Refused extends Schema.TaggedError<Refused>()("Refused", { message: Schema.String }) {}

const refuse = (message: string) => Effect.fail(new Refused({ message }))

const exec = (cmd: string, args: ReadonlyArray<string>, cwd: string) =>
  Effect.gen(function*() {
    const proc = yield* Process
    return yield* proc.run(cmd, args, cwd)
  }).pipe(Effect.catchTag("ProcessFailed", (error) => refuse(`${cmd} could not start: ${error.message}`)))

const read = (path: string) =>
  Effect.gen(function*() {
    const files = yield* Files
    return yield* files.read(path)
  }).pipe(Effect.catchTag("FileError", (error) => refuse(`${error.path}: ${error.message}`)))

const repoRoot = (cwd: string) =>
  exec("git", ["rev-parse", "--show-toplevel"], cwd).pipe(
    Effect.flatMap((result) =>
      result.code === 0 ? Effect.succeed(result.stdout.trim()) : refuse("not inside a git repository.")
    )
  )

const requireCleanTree = (root: string) =>
  exec("git", ["status", "--porcelain"], root).pipe(
    Effect.flatMap((result) => {
      const status = result.stdout.trimEnd()
      return status === "" ? Effect.void : refuse(`the tree is dirty; commit or remove these first:\n${status}`)
    })
  )

const requireNewTag = (root: string, tag: string) =>
  exec("git", ["rev-parse", "--quiet", "--verify", `refs/tags/${tag}`], root).pipe(
    Effect.flatMap((result) => result.code === 0 ? refuse(`tag ${tag} already exists.`) : Effect.void)
  )

const decodeManifest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ version: Schema.optionalKey(Schema.String) }))
)

const requirePackageVersion = (root: string, version: string) =>
  Effect.gen(function*() {
    const manifest = yield* decodeManifest(yield* read(`${root}/packages/rules/package.json`)).pipe(
      Effect.catchTag("SchemaError", (error) => refuse(`packages/rules/package.json is unreadable: ${error.message}`))
    )
    if (manifest.version !== version) {
      return yield* refuse(
        `packages/rules/package.json has version ${manifest.version ?? "(none)"}, not ${version}; bump it in its own commit first.`
      )
    }
  })

/** The text of the "## <version>" section, up to the next "## " heading. */
const changelogSection = (root: string, version: string) =>
  Effect.gen(function*() {
    const files = yield* Files
    const present = yield* files.exists(`${root}/${CHANGELOG}`).pipe(Effect.orElseSucceed(() => false))
    if (!present) {
      return yield* refuse(
        `${CHANGELOG} is missing. The changelog ships inside the package, so a consumer's install has it; add it there.`
      )
    }
    const lines = (yield* read(`${root}/${CHANGELOG}`)).split("\n")
    const start = lines.findIndex((line) => line === `## ${version}` || line.startsWith(`## ${version} `))
    if (start === -1) {
      return yield* refuse(`${CHANGELOG} has no "## ${version}" entry.`)
    }
    const rest = lines.slice(start + 1)
    const end = rest.findIndex((line) => line.startsWith("## "))
    return (end === -1 ? rest : rest.slice(0, end)).join("\n")
  })

const frontmatter = (text: string, key: string) => new RegExp(`^${key}: *(.+)$`, "mu").exec(text)?.[1]?.trim()

/** Rule ids whose doc says since: <version>: the rules this release adds or makes stricter. */
const rulesSince = (root: string, version: string) =>
  Effect.gen(function*() {
    const files = yield* Files
    const docs = (yield* files.list(`${root}/${RULE_DOCS}`).pipe(
      Effect.catchTag("FileError", (error) => refuse(`${error.path}: ${error.message}`))
    )).filter((path) => path.endsWith(".md"))
    const ids: Array<string> = []
    for (const doc of docs) {
      const text = yield* read(`${root}/${RULE_DOCS}/${doc}`)
      const id = frontmatter(text, "id")
      if (id !== undefined && frontmatter(text, "since") === version) {
        ids.push(id)
      }
    }
    return ids
  })

const requireChangelogEntry = (root: string, version: string) =>
  Effect.gen(function*() {
    const section = yield* changelogSection(root, version)
    const missing = (yield* rulesSince(root, version)).filter((id) => !section.includes(`\`${id}\``)).sort()
    if (missing.length > 0) {
      return yield* refuse(
        `${CHANGELOG}'s ${version} entry doesn't list these rules (since: ${version}), each with its baseline command or fix steps:\n` +
          missing.map((id) => `  ${id}`).join("\n")
      )
    }
  })

/** Runs each gate in order, passing its output on; the first that fails stops the release. */
const runGates = (root: string) =>
  Effect.forEach(GATES, (gate) =>
    Effect.gen(function*() {
      yield* Console.log(`release: pnpm ${gate}`)
      const result = yield* exec("pnpm", [gate], root)
      if (result.stdout.trim() !== "") {
        yield* Console.log(result.stdout.trimEnd())
      }
      if (result.stderr.trim() !== "") {
        yield* Console.error(result.stderr.trimEnd())
      }
      if (result.code !== 0) {
        return yield* refuse(`pnpm ${gate} failed (exit ${result.code}).`)
      }
    }), { discard: true })

const ready = (version: string) =>
  Effect.gen(function*() {
    const tag = `v${version}`
    const root = yield* repoRoot(process.cwd())
    yield* requireCleanTree(root)
    yield* requireNewTag(root, tag)
    yield* requirePackageVersion(root, version)
    yield* requireChangelogEntry(root, version)
    yield* runGates(root)
    const head = (yield* exec("git", ["rev-parse", "HEAD"], root)).stdout.trim()
    yield* Console.log(`release: ${tag} is ready. Tag it with:\n\n  git tag -a ${tag} -m "${tag}" ${head}`)
    return 0
  })

/** The exit code: 0 ready, 1 refused, 2 usage. */
const main = (argv: ReadonlyArray<string>) => {
  const [version, ...extra] = argv
  if (version === undefined || extra.length > 0 || !VERSION.test(version)) {
    return Console.error("usage: pnpm release <major.minor.patch>").pipe(Effect.as(2))
  }
  return ready(version).pipe(
    Effect.catchTag("Refused", (refused) => Console.error(`release: refused: ${refused.message}`).pipe(Effect.as(1)))
  )
}

process.exitCode = await Effect.runPromise(main(process.argv.slice(2)).pipe(Effect.provide(layer)))
