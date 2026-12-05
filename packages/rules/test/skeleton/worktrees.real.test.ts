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

})
