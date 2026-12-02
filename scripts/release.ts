/**
 * Readies a release of @standard/rules (design P9). Run from anywhere inside the repo:
 *
 *   node scripts/release.ts <version>        e.g. node scripts/release.ts 0.1.0
 *
 * It refuses (exit 1) when the tree is dirty, the tag already exists, packages/rules/package.json carries another
 * version, CHANGELOG.md has no "## <version>" section, or that section leaves out a rule whose doc says
 * `since: <version>`. Then it runs the gates (pnpm test, pnpm test:real, pnpm check) and, when all pass, prints the
 * git tag command. It never tags or pushes. A usage error exits 2.
 */
import { spawnSync } from "node:child_process"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

const GATES = ["test", "test:real", "check"] as const
const VERSION = /^\d+\.\d+\.\d+$/

class Refused extends Error {}

const run = (cmd: string, args: ReadonlyArray<string>, cwd: string) => {
  const result = spawnSync(cmd, args, { cwd, encoding: "utf8" })
  if (result.error !== undefined) {
    throw new Refused(`${cmd} could not start: ${result.error.message}`)
  }
  return { code: result.status ?? 1, stdout: result.stdout, stderr: result.stderr }
}

const repoRoot = () => {
  const result = run("git", ["rev-parse", "--show-toplevel"], process.cwd())
  if (result.code !== 0) {
    throw new Refused("not inside a git repository.")
  }
  return result.stdout.trim()
}

const requireCleanTree = (root: string) => {
  const status = run("git", ["status", "--porcelain"], root).stdout.trimEnd()
  if (status !== "") {
    throw new Refused(`the tree is dirty; commit or remove these first:\n${status}`)
  }
}

const requireNewTag = (root: string, tag: string) => {
  if (run("git", ["rev-parse", "--quiet", "--verify", `refs/tags/${tag}`], root).code === 0) {
    throw new Refused(`tag ${tag} already exists.`)
  }
}

const requirePackageVersion = (root: string, version: string) => {
  const manifest: { readonly version?: unknown } = JSON.parse(
    readFileSync(join(root, "packages/rules/package.json"), "utf8")
  )
  if (manifest.version !== version) {
    throw new Refused(
      `packages/rules/package.json has version ${String(manifest.version)}, not ${version}; bump it in its own commit first.`
    )
  }
}

/** The text of the "## <version>" section, up to the next "## " heading. */
const changelogSection = (root: string, version: string) => {
  const lines = readFileSync(join(root, "CHANGELOG.md"), "utf8").split("\n")
  const start = lines.findIndex((line) => line === `## ${version}` || line.startsWith(`## ${version} `))
  if (start === -1) {
    throw new Refused(`CHANGELOG.md has no "## ${version}" entry.`)
  }
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((line) => line.startsWith("## "))
  return (end === -1 ? rest : rest.slice(0, end)).join("\n")
}

const markdownFiles = (dir: string): ReadonlyArray<string> =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      return markdownFiles(path)
    }
    return entry.name.endsWith(".md") ? [path] : []
  })

const frontmatter = (text: string, key: string) => new RegExp(`^${key}: *(.+)$`, "m").exec(text)?.[1]?.trim()

/** Rule ids whose doc says since: <version>: the rules this release adds or makes stricter. */
const rulesSince = (root: string, version: string) =>
  markdownFiles(join(root, "packages/rules/docs/rules")).flatMap((file) => {
    const text = readFileSync(file, "utf8")
    const id = frontmatter(text, "id")
    return id !== undefined && frontmatter(text, "since") === version ? [id] : []
  })

const requireChangelogEntry = (root: string, version: string) => {
  const section = changelogSection(root, version)
  const missing = rulesSince(root, version).filter((id) => !section.includes(`\`${id}\``)).sort()
  if (missing.length > 0) {
    throw new Refused(
      `CHANGELOG.md's ${version} entry doesn't list these rules (since: ${version}), each with its baseline command or fix steps:\n` +
        missing.map((id) => `  ${id}`).join("\n")
    )
  }
}

const runGates = (root: string) => {
  for (const gate of GATES) {
    process.stdout.write(`release: pnpm ${gate}\n`)
    const result = spawnSync("pnpm", [gate], { cwd: root, stdio: "inherit" })
    if (result.status !== 0) {
      throw new Refused(`pnpm ${gate} failed (exit ${String(result.status ?? result.error?.message)}).`)
    }
  }
}

const main = (argv: ReadonlyArray<string>) => {
  const [version, ...extra] = argv
  if (version === undefined || extra.length > 0 || !VERSION.test(version)) {
    process.stderr.write("usage: node scripts/release.ts <major.minor.patch>\n")
    return 2
  }
  const tag = `v${version}`
  try {
    const root = repoRoot()
    requireCleanTree(root)
    requireNewTag(root, tag)
    requirePackageVersion(root, version)
    requireChangelogEntry(root, version)
    runGates(root)
    const head = run("git", ["rev-parse", "HEAD"], root).stdout.trim()
    process.stdout.write(`release: ${tag} is ready. Tag it with:\n\n  git tag -a ${tag} -m "${tag}" ${head}\n`)
    return 0
  } catch (error) {
    if (error instanceof Refused) {
      process.stderr.write(`release: refused: ${error.message}\n`)
      return 1
    }
    throw error
  }
}

process.exitCode = main(process.argv.slice(2))
