import { describe, expect, it } from "@effect/vitest"
import { Effect, Option, Ref } from "effect"
import { Files } from "../platform/index.ts"
import { ProcessCalls } from "../platform/testing/index.ts"
import { Decision, GuardEvent, load, parseClaude, postEdit, preEdit, run, stop } from "./index.ts"
import type { Edit } from "./index.ts"
import {
  CLAUDE_SESSION as ID,
  MAP,
  OWNS,
  payload,
  project,
  put,
  readState,
  readWorktreeState,
  ROOT,
  stage,
  STATE_ROOT,
  SUBAGENT_WORKTREE,
  withEnv,
  worktreeGitDir,
  worktreeStateFile
} from "./testing/index.ts"

/**
 * Design 5.4–5.6: an edit in a linked worktree under the root is judged as if the worktree were the project, against
 * the worktree's own start record; Stop on the root leaves worktrees out and accepts what a person approved in them.
 */

const AGENT = ".claude/worktrees/agent-x"

/** The project as git worktree add checks it out: the same files in the root and in each worktree. */
const checkout = {
  "package.json": "{}\n",
  "tsconfig.json": "{}\n",
  "standard.json": MAP,
  "src/a.ts": "export {}\n",
  "src/a.test.ts": "it()\n",
  "apps/server/package.json": "{}\n",
  "apps/server/src/x.ts": "export {}\n"
}

const inFolder = (folder: string, files: Readonly<Record<string, string>>) =>
  Object.fromEntries(Object.entries(files).map(([rel, text]) => [`${folder}/${rel}`, text]))

/** A worktree's files, with the .git file git worktree add writes. */
const worktreeFiles = (folder: string) =>
  inFolder(folder, { ...checkout, ".git": `gitdir: ${worktreeGitDir(folder)}\n` })

/** The template ignores .claude/worktrees/ (slice 3); a worktree elsewhere is an untracked folder. */
const ignored = (rel: string) => rel.startsWith(".claude/worktrees/")

/**
 * The project with worktrees at folders, made (their files there) unless made is false; owns, a slice's Owns; files,
 * paths (relative to ROOT) that hold other content from the start, a worktree's files and its first commit alike.
 */
const withWorktrees = (
  folders: ReadonlyArray<string>,
  options: { readonly owns?: ReadonlyArray<string>; readonly made?: boolean; readonly files?: Readonly<Record<string, string>> } = {}
) => {
  const made: Readonly<Record<string, string>> = options.made === false ? {} : Object.assign({}, ...folders.map(worktreeFiles))
  const absolute: Readonly<Record<string, string>> = options.owns === undefined ? {} : { [OWNS]: `${options.owns.join("\n")}\n` }
  return Effect.provide(project({ ...checkout, ...made, ...options.files }, { worktrees: folders, ignored, absolute }))
}

const sliceEnv = withEnv({ STANDARD_OWNS: OWNS, STANDARD_CHECK: "pnpm check" })
const personEnv = withEnv({ STANDARD_CHECK: "pnpm check" })

const write = (path: string, next: string, kind: Edit["kind"] = "update"): Edit => ({ path: `${ROOT}/${path}`, kind, next: Option.some(next) })
const decide = (...edits: ReadonlyArray<Edit>) => preEdit(ID, ROOT, edits, true)
const reasonOf = (decision: Decision): string => Decision.$is("Ask")(decision) || Decision.$is("Block")(decision) ? decision.reason : ""
const checks = Effect.flatMap(ProcessCalls, Ref.get)
const start = load(ID, ROOT, true)
const stopping = (continuing = false) => stop(ID, ROOT, continuing)

/** A protected edit in a checkout the person approves: PreEdit asks, the tool writes, PostEdit records the approval. */
const approvedEdit = (path: string, content: string) =>
  Effect.gen(function*() {
    expect(Decision.$is("Ask")(yield* decide(write(path, content)))).toBe(true)
    yield* put(path, content)
    yield* postEdit(ID, ROOT, [`${ROOT}/${path}`])
  })

const H = "{\"compilerOptions\":{\"strict\":true}}\n"
const H2 = "{\"compilerOptions\":{\"strict\":false}}\n"
const H3 = "{\"compilerOptions\":{}}\n"

describe.each([AGENT, "wt"])("preEdit: an edit in the worktree %s is judged as the project", (W) => {
  it.effect("no Owns: a source file is allowed, config is asked about naming the worktree, its .git is blocked", () =>
    Effect.gen(function*() {
      expect(yield* decide(write(`${W}/src/a.ts`, "export const a = 1\n"))).toEqual(Decision.Allow())
      const asked = yield* decide(write(`${W}/tsconfig.json`, H))
      expect(Decision.$is("Ask")(asked)).toBe(true)
      expect(reasonOf(asked).startsWith(`${W}: tsconfig.json (Config): config is part of the standard's gate`)).toBe(true)
      const git = yield* decide(write(`${W}/.git`, "gitdir: /elsewhere\n"))
      expect(Decision.$is("Block")(git)).toBe(true)
      expect(reasonOf(git)).toContain(`${W}: .git (Git)`)
    }).pipe(personEnv, withWorktrees([W])))

  it.effect("Owns apps/*/src/**: the worktree's source is owned, its package.json blocked; the root is as before", () =>
    Effect.gen(function*() {
      expect(yield* decide(write(`${W}/apps/server/src/x.ts`, "export const x = 1\n"))).toEqual(Decision.Allow())
      const blocked = yield* decide(write(`${W}/apps/server/package.json`, "{\"x\":1}\n"))
      expect(Decision.$is("Block")(blocked)).toBe(true)
      expect(reasonOf(blocked).startsWith(`Blocked: ${W}: apps/server/package.json (Config)`)).toBe(true)
      expect(yield* decide(write("apps/server/src/x.ts", "export const x = 2\n"))).toEqual(Decision.Allow())
    }).pipe(sliceEnv, withWorktrees([W], { owns: ["apps/*/src/**"] })))

  it.effect("Tests: a test file the worktree held at first sight is asked about; a new one is allowed", () =>
    Effect.gen(function*() {
      const asked = yield* decide(write(`${W}/src/a.test.ts`, "it.skip()\n"))
      expect(Decision.$is("Ask")(asked)).toBe(true)
      expect(reasonOf(asked)).toContain(`${W}: src/a.test.ts (Tests)`)
      expect(yield* decide(write(`${W}/src/b.test.ts`, "it()\n", "create"))).toEqual(Decision.Allow())
    }).pipe(personEnv, withWorktrees([W])))
})

describe("preEdit: a worktree's start record", () => {
  it.effect("the first edit in a worktree writes its own record; the session record's asked stays as it was", () =>
    Effect.gen(function*() {
      const files = yield* Files
      expect(yield* files.exists(worktreeStateFile(ID, AGENT))).toBe(false)
      expect(Decision.$is("Ask")(yield* decide(write(`${AGENT}/tsconfig.json`, H)))).toBe(true)
      expect(worktreeStateFile(ID, AGENT)).toMatch(new RegExp(`^${STATE_ROOT}/${ID}\\.wt-[0-9a-f]{16}\\.json$`, "u"))
      const record = yield* readWorktreeState(ID, AGENT)
      expect(record.worktree).toBe(`${ROOT}/${AGENT}`)
      expect(record.gitDir).toBe(worktreeGitDir(AGENT))
      expect(record.asked).toEqual(["tsconfig.json"])
      expect(record.snapshot["tsconfig.json"]).toBeDefined()
      expect((yield* readState(ID)).asked).toEqual([])
      // A second subagent, in another worktree: a record of its own.
      expect(yield* decide(write("wt/src/a.ts", "export const b = 1\n"))).toEqual(Decision.Allow())
      expect(worktreeStateFile(ID, "wt")).not.toBe(worktreeStateFile(ID, AGENT))
      expect((yield* readWorktreeState(ID, "wt")).asked).toEqual([])
      expect((yield* readWorktreeState(ID, AGENT)).asked).toEqual(["tsconfig.json"])
    }).pipe(personEnv, withWorktrees([AGENT, "wt"])))

  it.effect("PostEdit records the approval in the worktree's record, by the path relative to the worktree", () =>
    Effect.gen(function*() {
      yield* approvedEdit(`${AGENT}/tsconfig.json`, H)
      const record = yield* readWorktreeState(ID, AGENT)
      expect(Object.keys(record.approved)).toEqual(["tsconfig.json"])
      expect(record.approvedBlobs["tsconfig.json"]).toHaveLength(1)
      expect(record.asked).toEqual([])
      expect((yield* readState(ID)).approved).toEqual({})
    }).pipe(personEnv, withWorktrees([AGENT])))
})

describe("preEdit: a worktree's protected files start as the root's start has them (design R4, review 2)", () => {
  const WEAK = "{\"scripts\":{\"test\":\"true\"}}\n"
  const CHANGED = "it has changed since the session started"

  it.effect("a protected file a shell changed before the first edit blocks as changed since the start; put back, it asks", () =>
    Effect.gen(function*() {
      yield* start
      yield* put(`${AGENT}/package.json`, WEAK)
      const blocked = yield* decide(write(`${AGENT}/package.json`, "{\"scripts\":{\"test\":\"true\"} }\n"))
      expect(Decision.$is("Block")(blocked)).toBe(true)
      expect(reasonOf(blocked)).toContain(`Blocked: ${AGENT}: package.json (Config): ${CHANGED}`)
      expect(reasonOf(blocked)).toContain("Put it back as the project had it when the session started")
      yield* put(`${AGENT}/package.json`, "{}\n")
      expect(Decision.$is("Ask")(yield* decide(write(`${AGENT}/package.json`, "{ }\n")))).toBe(true)
    }).pipe(withWorktrees([AGENT]), personEnv))

  it.effect("a worktree whose own files and HEAD hold a weaker package.json (a commit there, or an older commit) blocks; as the root's start, it asks", () =>
    Effect.gen(function*() {
      yield* start
      const blocked = yield* decide(write(`${AGENT}/package.json`, "{\"scripts\":{\"test\":\"true\"} }\n"))
      expect(Decision.$is("Block")(blocked)).toBe(true)
      expect(reasonOf(blocked)).toContain(`Blocked: ${AGENT}: package.json (Config): ${CHANGED}`)
      yield* put(`${AGENT}/package.json`, "{}\n")
      expect(Decision.$is("Ask")(yield* decide(write(`${AGENT}/package.json`, "{ }\n")))).toBe(true)
    }).pipe(withWorktrees([AGENT], { files: { [`${AGENT}/package.json`]: WEAK } }), personEnv))

  it.effect("a protected file a shell deleted before the first edit: rewriting it blocks, in a worktree as in the root", () =>
    Effect.gen(function*() {
      const files = yield* Files
      yield* start
      yield* files.rename(`${ROOT}/${AGENT}/src/a.test.ts`, "/gone/worktree.test.ts")
      const inWorktree = yield* decide(write(`${AGENT}/src/a.test.ts`, "it.skip()\n", "create"))
      expect(Decision.$is("Block")(inWorktree)).toBe(true)
      expect(reasonOf(inWorktree)).toContain(`Blocked: ${AGENT}: src/a.test.ts (Tests): ${CHANGED}`)
      yield* files.rename(`${ROOT}/src/a.test.ts`, "/gone/root.test.ts")
      const inRoot = yield* decide(write("src/a.test.ts", "it.skip()\n", "create"))
      expect(Decision.$is("Block")(inRoot)).toBe(true)
      expect(reasonOf(inRoot)).toContain(`Blocked: src/a.test.ts (Tests): ${CHANGED}`)
    }).pipe(withWorktrees([AGENT]), personEnv))

  it.effect("a protected file the root's start doesn't have blocks; a new test file and a changed source file don't", () =>
    Effect.gen(function*() {
      yield* start
      yield* put(`${AGENT}/apps/web/package.json`, WEAK)
      yield* put(`${AGENT}/src/b.test.ts`, "it()\n")
      yield* put(`${AGENT}/src/a.ts`, "export const a = 2\n")
      expect(Decision.$is("Block")(yield* decide(write(`${AGENT}/apps/web/package.json`, "{}\n")))).toBe(true)
      expect(yield* decide(write(`${AGENT}/src/b.test.ts`, "it(1)\n"))).toEqual(Decision.Allow())
      expect(yield* decide(write(`${AGENT}/src/a.ts`, "export const a = 3\n"))).toEqual(Decision.Allow())
    }).pipe(withWorktrees([AGENT]), personEnv))

  it.effect("a map a shell widened before the first edit starts as the root's: an edit to it is blocked, not judged against it", () =>
    Effect.gen(function*() {
      yield* start
      const wide = `${JSON.stringify({ modules: { a: { path: "src/a", mayUse: ["b"] }, b: { path: "src/b", mayUse: ["a"] } } })}\n`
      yield* put(`${AGENT}/standard.json`, wide)
      expect(Decision.$is("Block")(yield* decide(write(`${AGENT}/standard.json`, wide)))).toBe(true)
      const record = yield* readWorktreeState(ID, AGENT)
      expect(record.map).toBe(MAP)
    }).pipe(withWorktrees([AGENT]), personEnv))
})

describe("stop: worktrees under the root", () => {
  it.effect("a worktree made after the start, with files in it, leaves the root unchanged: Allow, no check run", () =>
    Effect.gen(function*() {
      yield* start
      for (const [rel, text] of Object.entries({ ...worktreeFiles(AGENT), ...worktreeFiles("wt") })) {
        yield* put(rel, text)
      }
      expect(yield* stopping()).toEqual(Decision.Allow())
      expect(yield* checks).toEqual([])
    }).pipe(sliceEnv, withWorktrees([AGENT, "wt"], { owns: ["src/**"], made: false })))

  it.effect("content approved in a worktree is accepted in the root; other content isn't", () =>
    Effect.gen(function*() {
      yield* start
      yield* approvedEdit(`${AGENT}/tsconfig.json`, H)
      yield* put("tsconfig.json", H)
      expect(yield* stopping()).toEqual(Decision.Allow())
      expect(yield* checks).toHaveLength(1)
      yield* put("tsconfig.json", H2)
      const failed = yield* stopping()
      expect(Decision.$is("Block")(failed)).toBe(true)
      expect(reasonOf(failed)).toContain("tsconfig.json (Config)")
      expect(yield* checks).toHaveLength(1)
    }).pipe(personEnv, withWorktrees([AGENT])))

  it.effect("a blob approved in a worktree counts for git's staged copy in the root, and stops counting with its record", () =>
    Effect.gen(function*() {
      const files = yield* Files
      yield* start
      yield* approvedEdit(`${AGENT}/tsconfig.json`, H)
      yield* approvedEdit("tsconfig.json", H2)
      // The worktree's content staged in the root, its working file as the person approved it there.
      yield* put("tsconfig.json", H)
      yield* stage("tsconfig.json")
      yield* put("tsconfig.json", H2)
      const record = worktreeStateFile(ID, AGENT)
      yield* files.rename(record, `${STATE_ROOT}/elsewhere.json`)
      const failed = yield* stopping()
      expect(Decision.$is("Block")(failed)).toBe(true)
      expect(reasonOf(failed)).toContain("tsconfig.json (Config): the copy staged in git's index isn't the working tree's")
      yield* files.rename(`${STATE_ROOT}/elsewhere.json`, record)
      expect(yield* stopping(true)).toEqual(Decision.Allow())
    }).pipe(personEnv, withWorktrees([AGENT])))

  it.effect("two worktrees approve the same path at different content: the root at either passes", () =>
    Effect.gen(function*() {
      yield* start
      yield* approvedEdit(`${AGENT}/tsconfig.json`, H)
      yield* approvedEdit("wt/tsconfig.json", H2)
      yield* put("tsconfig.json", H)
      expect(yield* stopping()).toEqual(Decision.Allow())
      yield* put("tsconfig.json", H2)
      expect(yield* stopping()).toEqual(Decision.Allow())
      yield* put("tsconfig.json", H3)
      expect(Decision.$is("Block")(yield* stopping())).toBe(true)
    }).pipe(personEnv, withWorktrees([AGENT, "wt"])))

  it.effect("a worktree record whose git dir no longer matches is made afresh, and its approvals are gone", () =>
    Effect.gen(function*() {
      const files = yield* Files
      yield* start
      yield* approvedEdit(`${AGENT}/tsconfig.json`, H)
      const old = yield* readWorktreeState(ID, AGENT)
      yield* files.write(worktreeStateFile(ID, AGENT), `${JSON.stringify({ ...old, gitDir: `${ROOT}/.git/worktrees/gone` })}\n`)
      expect(yield* decide(write(`${AGENT}/src/a.ts`, "export const a = 2\n"))).toEqual(Decision.Allow())
      const fresh = yield* readWorktreeState(ID, AGENT)
      expect(fresh.gitDir).toBe(worktreeGitDir(AGENT))
      expect(fresh.approved).toEqual({})
      expect(fresh.approvedBlobs).toEqual({})
      yield* put("tsconfig.json", H)
      expect(Decision.$is("Block")(yield* stopping())).toBe(true)
    }).pipe(personEnv, withWorktrees([AGENT])))
})

describe("the recorded worktree-subagent Write", () => {
  const SUBAGENT_SESSION = "c1c59d49-2920-48c1-b64c-006e70650333"
  const OUT = `${ROOT}/${SUBAGENT_WORKTREE}/out.txt`

  it.effect("the Claude adapter decodes it, unchanged, into a PreEdit with its absolute file_path", () =>
    Effect.gen(function*() {
      expect(yield* parseClaude("pre-edit", payload("claude-worktree-write"))).toEqual(
        GuardEvent.PreEdit({
          session: SUBAGENT_SESSION,
          cwd: `${ROOT}/${SUBAGENT_WORKTREE}`,
          edits: [{ path: OUT, kind: "create", next: Option.some("x") }],
          canAsk: true
        })
      )
    }).pipe(personEnv, withWorktrees([SUBAGENT_WORKTREE])))

  it.effect("the guard lets it through, in the session rooted at the project; config there is asked about", () =>
    Effect.gen(function*() {
      expect(yield* run(["claude", "pre-edit"], payload("claude-worktree-write"))).toEqual({ stdout: "", stderr: "", code: 0 })
      expect((yield* readState(SUBAGENT_SESSION)).root).toBe(ROOT)
      const config = payload("claude-worktree-write", {
        tool_input: { file_path: `${ROOT}/${SUBAGENT_WORKTREE}/tsconfig.json`, content: H }
      })
      const asked = yield* run(["claude", "pre-edit"], config)
      expect(asked.code).toBe(0)
      expect(asked.stdout).toContain(`${SUBAGENT_WORKTREE}: tsconfig.json (Config)`)
    }).pipe(withEnv({ CLAUDE_PROJECT_DIR: ROOT }), withWorktrees([SUBAGENT_WORKTREE])))
})
