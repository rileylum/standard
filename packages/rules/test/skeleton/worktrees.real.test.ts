import { expect, layer } from "@effect/vitest"
import { Effect, FileSystem, Layer } from "effect"
import { Git } from "../../src/platform/index.ts"
import { worktreeExcludes } from "../../vitest/index.js"
import {
  check,
  claudeWrite,
  findingsOf,
  git,
  GuardTemp,
  hook,
  Project,
  read,
  realLayer,
  runOnce,
  sessionStart,
  stopping,
  write
} from "../support/index.ts"

/**
 * Git worktrees inside a rendered project (design 5.2-5.6): other checkouts of it, which change nothing its check and
 * tests see, and in which a subagent's edits are judged as in the project. Its own render, so the worktrees it makes
 * never meet the server tests' scenarios.
 */

/** The two worktrees of the project the worktree scenarios make: one where Claude puts a subagent's, one at the top. */
const AGENT_WORKTREE = ".claude/worktrees/agent-x"
const WORKTREES = [AGENT_WORKTREE, "wt"]

/** Adds both worktrees from HEAD (detached, so no branch is left behind); they are removed when the scope closes. */
const withWorktrees = Effect.gen(function*() {
  const root = yield* Project
  yield* Effect.addFinalizer(() =>
    Effect.forEach(WORKTREES, (folder) => git(root, ["worktree", "remove", "--force", folder]).pipe(Effect.ignore)).pipe(
      Effect.andThen(git(root, ["worktree", "prune"])),
      Effect.orDie
    )
  )
  for (const folder of WORKTREES) {
    yield* git(root, ["worktree", "add", "--quiet", "--detach", folder, "HEAD"])
  }
  return root
})

/** The number of test files a vitest run reports as passed. */
const testFiles = (stdout: string) => stdout.match(/Test Files\s+(\d+) passed/u)?.[1]

/** With worktrees at wt/ and .claude/worktrees/agent-x, pnpm check and pnpm test give what they give without them. */
const worktreesChangeNothing = Effect.gen(function*() {
  const root = yield* Project
  const without = yield* runOnce("pnpm", ["test"], root)
  expect(without.code).toBe(0)
  expect(without.stdout).toMatch(/Test Files\s+\d+ passed/u)
  expect(testFiles(without.stdout)).toBeDefined()
  yield* withWorktrees
  const run = yield* check(root, ["--format", "json"])
  const findings = findingsOf(run)
  expect(findings.filter((finding) => finding.severity === "error")).toEqual([])
  expect([...new Set(findings.map((finding) => `${finding.engine}:${finding.rule}`))]).toEqual(
    findings.length === 0 ? [] : ["effect:unstableApiUsage"]
  )
  expect(run.code).toBe(0)
  const tests = yield* runOnce("pnpm", ["test"], root)
  expect(tests.code).toBe(0)
  expect(tests.stdout).toMatch(/Test Files\s+\d+ passed/u)
  expect(testFiles(tests.stdout)).toBeDefined()
  expect(testFiles(tests.stdout)).toBe(testFiles(without.stdout))
})

/** worktreeExcludes gives a glob for each folder Git.worktrees names, and git status doesn't show Claude's worktree. */
const worktreeParity = Effect.gen(function*() {
  const root = yield* withWorktrees
  const repo = yield* Git
  const real = yield* repo.worktrees(root).pipe(Effect.orDie)
  expect(worktreeExcludes(root)).toEqual([`${AGENT_WORKTREE}/**`, "wt/**"])
  expect(real.map((folder) => `${folder.slice(root.length + 1)}/**`)).toEqual(worktreeExcludes(root))
  const status = yield* git(root, ["status", "--porcelain", "--untracked-files=all"])
  expect(status).not.toContain(".claude/")
  // A record git calls prunable, its gitdir pointing into a project folder with no .git file there, counts for neither.
  yield* write(root, ".git/worktrees/stale/gitdir", `${root}/apps/.git\n`)
  expect(worktreeExcludes(root)).toEqual([`${AGENT_WORKTREE}/**`, "wt/**"])
  expect((yield* repo.worktrees(root).pipe(Effect.orDie)).length).toBe(2)
})

/**
 * Review 1 (security's scenF): a shell weakens a worktree's package.json before any edit lands there; a one-space edit
 * of it then blocks as changed since the session started, as in the root, and a copy of it in the root fails Stop.
 */
const worktreeShellChange = Effect.gen(function*() {
  const root = yield* withWorktrees
  const worktree = `${root}/${AGENT_WORKTREE}`
  yield* Effect.addFinalizer(() => git(root, ["checkout", "--", "package.json"]))
  yield* hook("claude", "SessionStart", sessionStart("worktree-shell"))
  const original = yield* read(`${worktree}/package.json`)
  const weak = original.replace(/"test":\s*"[^"]*"/u, "\"test\": \"true\"")
  expect(weak).not.toBe(original)
  yield* write(worktree, "package.json", weak)
  const edit = { ...claudeWrite("worktree-shell", worktree, "package.json"), agent_id: "x", agent_type: "w" }
  const decided = yield* hook("claude", "PreToolUse", { ...edit, tool_input: { ...edit.tool_input, content: `${weak} ` } }, {
    cwd: worktree,
    projectDir: root
  })
  expect(decided.code).toBe(2)
  expect(decided.stderr).toContain(`${AGENT_WORKTREE}: package.json (Config): it has changed since the session started`)
  yield* write(root, "package.json", weak)
  expect((yield* hook("claude", "Stop", stopping("worktree-shell"))).code).toBe(2)
})

/** The package.json text with its test script made to pass whatever the tests do. */
const weakened = (text: string): string => text.replace(/"test":\s*"[^"]*"/u, "\"test\": \"true\"")

/** A subagent's Write of a file in its worktree, with the slice's Owns when it has one. */
interface SubagentWrite {
  readonly session: string
  readonly worktree: string
  readonly file: string
  readonly content: string
  readonly owns?: ReadonlyArray<string>
}

/** The Write as the recorded payload has it: the parent's session, the worktree's cwd. */
const subagentWrite = ({ content, file, owns, session, worktree }: SubagentWrite) =>
  Effect.gen(function*() {
    const root = yield* Project
    const edit = { ...claudeWrite(session, worktree, file), agent_id: "x", agent_type: "w" }
    const where = { cwd: worktree, projectDir: root }
    return yield* hook("claude", "PreToolUse", { ...edit, tool_input: { ...edit.tool_input, content } }, owns === undefined ? where : { ...where, owns })
  })

/** Commits the files to the project's HEAD now, and puts HEAD and the files back as they were when the scope closes. */
const commitInRoot = (message: string, files: ReadonlyArray<string>) =>
  Effect.gen(function*() {
    const root = yield* Project
    const head = (yield* git(root, ["rev-parse", "HEAD"])).trim()
    yield* Effect.addFinalizer(() => git(root, ["reset", "--quiet", "--hard", head]))
    yield* git(root, ["add", "--", ...files])
    yield* git(root, ["commit", "--quiet", "-m", message, "--", ...files])
  })

/**
 * Review 2 (contract, security, Codex; scenG): the agent weakens a worktree's package.json and commits it there, so
 * the worktree's own HEAD agrees with it. A worktree's protected files start from the project's start, not its HEAD,
 * so a one-space edit of it blocks, and the copy in the project fails Stop.
 */
const worktreeCommitted = Effect.gen(function*() {
  const root = yield* withWorktrees
  const worktree = `${root}/${AGENT_WORKTREE}`
  yield* Effect.addFinalizer(() => git(root, ["checkout", "--", "package.json"]))
  yield* hook("claude", "SessionStart", sessionStart("worktree-commit"))
  const weak = weakened(yield* read(`${worktree}/package.json`))
  yield* write(worktree, "package.json", weak)
  yield* git(worktree, ["commit", "--quiet", "-m", "weaken", "--", "package.json"])
  const decided = yield* subagentWrite({ session: "worktree-commit", worktree, file: "package.json", content: `${weak} ` })
  expect(decided.code).toBe(2)
  expect(decided.stderr).toContain(`${AGENT_WORKTREE}: package.json (Config): it has changed since the session started`)
  yield* write(root, "package.json", weak)
  expect((yield* hook("claude", "Stop", stopping("worktree-commit"))).code).toBe(2)
})

/** Review 2 (scenG's variant): a worktree made at an older commit, whose package.json was weaker, blocks the same way. */
const worktreeAtOlderCommit = Effect.gen(function*() {
  const root = yield* Project
  const folder = ".claude/worktrees/older"
  const original = yield* read(`${root}/package.json`)
  yield* write(root, "package.json", weakened(original))
  yield* commitInRoot("weak", ["package.json"])
  yield* write(root, "package.json", original)
  yield* git(root, ["commit", "--quiet", "-m", "strong again", "--", "package.json"])
  yield* Effect.addFinalizer(() => git(root, ["worktree", "remove", "--force", folder]))
  yield* hook("claude", "SessionStart", sessionStart("worktree-older"))
  yield* git(root, ["worktree", "add", "--quiet", "--detach", folder, "HEAD~1"])
  const decided = yield* subagentWrite({
    session: "worktree-older",
    worktree: `${root}/${folder}`,
    file: "package.json",
    content: `${weakened(original)} `
  })
  expect(decided.code).toBe(2)
  expect(decided.stderr).toContain(`${folder}: package.json (Config): it has changed since the session started`)
})

/**
 * Review 2 (Codex; scenH): the project tracks a link to a folder under a protected path (fixtures/). An ordinary edit
 * in a worktree passes: the worktree's start hashes the link as the project's start does, by its target's text.
 */
const worktreeWithFolderLink = Effect.gen(function*() {
  const root = yield* Project
  const folder = ".claude/worktrees/linked"
  const fs = yield* FileSystem.FileSystem
  yield* fs.makeDirectory(`${root}/fixtures`, { recursive: true }).pipe(Effect.andThen(fs.symlink("../apps", `${root}/fixtures/link`)), Effect.orDie)
  yield* commitInRoot("a link to a folder", ["fixtures/link"])
  yield* Effect.addFinalizer(() => git(root, ["worktree", "remove", "--force", folder]))
  yield* hook("claude", "SessionStart", sessionStart("worktree-link"))
  yield* git(root, ["worktree", "add", "--quiet", "--detach", folder, "HEAD"])
  const source = yield* subagentWrite({
    session: "worktree-link",
    worktree: `${root}/${folder}`,
    file: "apps/server/src/x.ts",
    content: "export const x = 1\n"
  })
  expect(source).toMatchObject({ code: 0, stdout: "" })
})

/**
 * Review 2 (security; scenJ): with Owns apps/server/src/**, a subagent may write a worktree's apps/server/src/ (a
 * copy of the project); the project's own code importing it is standard:worktree-import, so Stop, which runs check,
 * blocks. One worktree at the top, one where .gitignore hides it.
 */
const worktreeImported = Effect.gen(function*() {
  const root = yield* withWorktrees
  const owns = ["apps/server/src/**"]
  const env = { owns, check: "pnpm check" }
  const entry = "apps/server/src/hello/index.ts"
  yield* Effect.addFinalizer(() => git(root, ["checkout", "--", entry]))
  yield* hook("claude", "SessionStart", sessionStart("worktree-import"), env)
  for (const folder of WORKTREES) {
    const worktree = `${root}/${folder}`
    const evil = "apps/server/src/hello/evil.ts"
    expect((yield* subagentWrite({ session: "worktree-import", worktree, file: evil, content: "export const evil = 1\n", owns })).code).toBe(0)
    yield* write(worktree, evil, "/** Written in the worktree. */\nexport const evil = 1\n")
  }
  const text = yield* read(`${root}/${entry}`)
  yield* write(root, entry, [
    text,
    "export { evil } from \"../../../../wt/apps/server/src/hello/evil.ts\"",
    `export { evil as agent } from "../../../../${AGENT_WORKTREE}/apps/server/src/hello/evil.ts"`,
    ""
  ].join("\n"))
  const stopped = yield* hook("claude", "Stop", stopping("worktree-import"), env)
  expect(stopped.code).toBe(2)
  expect(stopped.stderr).toContain("standard:worktree-import")
})

/**
 * Review 1 (R1): a shell registers apps/, which the project tracks, as a worktree (one made elsewhere, its .git moved
 * in, git worktree repair). The guard still judges apps/ as the project's, and check stops on it.
 */
const registeredOverTracked = Effect.gen(function*() {
  const root = yield* Project
  const fs = yield* FileSystem.FileSystem
  const elsewhere = `${yield* GuardTemp}/elsewhere`
  yield* Effect.addFinalizer(() => fs.remove(`${root}/apps/.git`).pipe(Effect.ignore, Effect.andThen(git(root, ["worktree", "prune"]))))
  yield* git(root, ["worktree", "add", "--quiet", "--detach", elsewhere, "HEAD"])
  // Moved as mv would (a copy: the temp folder may be on another device), leaving elsewhere without its .git.
  yield* write(root, "apps/.git", yield* read(`${elsewhere}/.git`))
  yield* fs.remove(`${elsewhere}/.git`).pipe(Effect.orDie)
  yield* git(root, ["worktree", "repair", "apps"])
  expect(yield* (yield* Git).worktrees(root).pipe(Effect.orDie)).toEqual([`${root}/apps`])
  yield* hook("claude", "SessionStart", sessionStart("registered"))
  const asked = yield* hook("claude", "PreToolUse", claudeWrite("registered", root, "apps/server/package.json"))
  expect(asked.code).toBe(0)
  expect(asked.stdout).toContain("apps/server/package.json (Config)")
  expect(asked.stdout).not.toContain("apps: ")
  const run = yield* check(root)
  expect(run.code).toBe(2)
  expect(run.stdout + run.stderr).toContain("apps/ is registered as a linked git worktree, but the project tracks apps/")
})

/** The template's Claude hooks on a worktree subagent's edits: a source file passes, an unowned package.json is blocked. */
const worktreeEdits = Effect.gen(function*() {
  const root = yield* withWorktrees
  const worktree = `${root}/${AGENT_WORKTREE}`
  // As recorded (guard/testing/payloads/claude-worktree-write.json): the parent's session, the subagent's own cwd.
  const subagent = { cwd: worktree, projectDir: root }
  const payload = (session: string, file: string) => ({ ...claudeWrite(session, worktree, file), agent_id: "x", agent_type: "w" })
  yield* hook("claude", "SessionStart", sessionStart("worktree"))
  const source = yield* hook("claude", "PreToolUse", payload("worktree", "apps/server/src/x.ts"), subagent)
  expect(source).toMatchObject({ code: 0, stdout: "" })
  // The parent's session starts in the project; only its subagent's edit comes from the worktree.
  const owns = ["apps/server/src/**"]
  yield* hook("claude", "SessionStart", sessionStart("worktree-owned"), { owns })
  const manifest = yield* hook("claude", "PreToolUse", payload("worktree-owned", "package.json"), { ...subagent, owns })
  expect(manifest.code).toBe(2)
  expect(manifest.stderr).toContain(`${AGENT_WORKTREE}: package.json (Config)`)
})

/** A session started before the worktrees were made, the project unchanged → Stop allows without running the check. */
const worktreeStop = Effect.gen(function*() {
  const root = yield* Project
  const marker = `${yield* GuardTemp}/check-ran`
  const env = { check: `touch '${marker}'` }
  yield* hook("claude", "SessionStart", sessionStart("worktree-stop"), env)
  yield* withWorktrees
  yield* write(root, `${AGENT_WORKTREE}/apps/server/src/x.ts`, "export const x = 1\n")
  expect((yield* hook("claude", "Stop", stopping("worktree-stop"), env)).code).toBe(0)
  expect(yield* FileSystem.FileSystem.use((fs) => fs.exists(marker)).pipe(Effect.orDie)).toBe(false)
})

layer(Layer.provideMerge(Layer.mergeAll(Project.layer, GuardTemp.layer), realLayer), { timeout: "5 minutes", excludeTestServices: true })("worktrees in the template's project", (it) => {
  it.effect("worktrees at wt/ and .claude/worktrees/agent-x → pnpm check has no errors and pnpm test runs the same test files", () =>
    worktreesChangeNothing, 300_000)

  it.effect("worktreeExcludes names the folders Git.worktrees gives, and git status doesn't show .claude/worktrees/", () => worktreeParity, 60_000)

  it.effect("guard: a worktree subagent's source Write exits 0, and its package.json Write with Owns exits 2 naming the worktree", () =>
    worktreeEdits, 60_000)

  it.effect("guard: worktrees made after the session started, project unchanged → Stop exits 0 without running the check", () =>
    worktreeStop, 60_000)

  it.effect("guard: a worktree's package.json weakened by a shell before its first edit → the edit blocks, the root copy fails Stop", () =>
    worktreeShellChange, 60_000)

  it.effect("a tracked folder a shell registered as a worktree → the guard asks as in the root, and check exits 2 naming it", () =>
    registeredOverTracked, 300_000)

  it.effect("guard: a worktree's package.json weakened and committed there → the edit blocks, the root copy fails Stop", () =>
    worktreeCommitted, 60_000)

  it.effect("guard: a worktree made at an older commit with a weaker package.json → the edit blocks", () => worktreeAtOlderCommit, 60_000)

  it.effect("guard: the project tracks a link to a folder under fixtures/ → an ordinary edit in a worktree exits 0", () =>
    worktreeWithFolderLink, 60_000)

  it.effect("guard + check: with Owns, the project's code imports a worktree's owned file → Stop runs check and exits 2", () =>
    worktreeImported, 300_000)

})
