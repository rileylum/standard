/**
 * Writes docs/rules/oxlint/inherited/<plugin>/<rule>.md for every rule the preset enables that the package doesn't
 * add or configure (design P14), from a saved `oxlint --print-config` output: the recording acl/oxlint's tests keep.
 * Refresh that recording with `RECORD=1 pnpm test:real`, then run, from packages/rules:
 *   node src/acl/oxlint/gen-inherited.ts src/acl/oxlint/testing/recordings/print-config.json
 * A rule counts as added or configured when docs/rules/oxlint/ holds a hand-written doc with its id. A doc already
 * written keeps its since; a rule new to the preset gets the package's version (package.json), the release it ships in.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { Effect, Schema } from "effect"
import { decodePrintConfig, enabledRules, inheritedDocs } from "./index.ts"

const docsDir = fileURLToPath(new URL("../../../docs/rules/oxlint/", import.meta.url))
const inheritedDir = join(docsDir, "inherited")
const manifestFile = fileURLToPath(new URL("../../../package.json", import.meta.url))

const markdown = (dir: string): ReadonlyArray<string> =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((path) => path.endsWith(".md")).map((path) => join(dir, path))
    : []

/** A frontmatter field of a rule doc. */
const frontmatter = (text: string, key: string): string | undefined =>
  new RegExp(`^${key}:\\s*(\\S+)\\s*$`, "mu").exec(text)?.[1]

const handWritten = new Set(
  markdown(docsDir)
    .filter((file) => relative(docsDir, file).split("/")[0] !== "inherited")
    .map((file) => frontmatter(readFileSync(file, "utf8"), "id"))
    .filter((id) => id !== undefined)
)

/** The since of every inherited doc on disk, by id, read before the folder is rewritten. */
const existingSince = new Map(
  markdown(inheritedDir).flatMap((file) => {
    const text = readFileSync(file, "utf8")
    const [id, since] = [frontmatter(text, "id"), frontmatter(text, "since")]
    return id === undefined || since === undefined ? [] : [[id, since] as const]
  })
)
const { version } = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ version: Schema.String })))(
  readFileSync(manifestFile, "utf8")
)

/** A recorded run, as acl/oxlint's tests store it: the print-config JSON is its stdout. */
const decodeRecording = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ stdout: Schema.String })))

const [printConfigFile] = process.argv.slice(2)
if (printConfigFile === undefined) {
  throw new Error("usage: node src/acl/oxlint/gen-inherited.ts <print-config recording>")
}
const docs = await Effect.runPromise(
  decodePrintConfig(decodeRecording(readFileSync(printConfigFile, "utf8")).stdout).pipe(
    Effect.flatMap((config) => inheritedDocs(enabledRules(config), handWritten, (id) => existingSince.get(id) ?? version))
  )
)

rmSync(inheritedDir, { recursive: true, force: true })
for (const doc of docs) {
  const file = join(docsDir, doc.path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, doc.content)
}
process.stdout.write(`wrote ${docs.length} inherited rule docs; ${handWritten.size} hand-written\n`)
