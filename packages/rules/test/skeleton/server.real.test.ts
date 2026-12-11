import { expect, layer } from "@effect/vitest"
import { Effect, FileSystem, Layer, Schedule } from "effect"
import {
  append,
  check,
  claudeWrite,
  codexUpdate,
  findingsOf,
  freePort,
  git,
  GuardTemp,
  hook,
  ipv6Loopback,
  postStatus,
  Project,
  read,
  realLayer,
  rulesOf,
  runOnce,
  runUntilOk,
  sessionStart,
  SKELETON_NAME,
  skeletonTag,
  startProcess,
  stopping,
  write
} from "../support/index.ts"

/**
 * The template's root, protocol and apps/server, end to end: one project rendered from a tagged clone and installed
 * for real, then checked, tested, served and broken on purpose. The tests share the project and run in order; each
 * puts back what it changes. Test services are left out, so the client's retries run on real time while the server starts.
 */

/** Puts back what a guard scenario changed: the files as HEAD has them, staged copies too, and the stuck file. */
const restoring = (...files: ReadonlyArray<string>) =>
  Effect.gen(function*() {
    const root = yield* Project
    const fs = yield* FileSystem.FileSystem
    yield* Effect.addFinalizer(() =>
      git(root, ["checkout", "HEAD", "--", ...files]).pipe(Effect.andThen(fs.remove(`${root}/stuck.md`, { force: true })), Effect.orDie)
    )
    return root
  })

/** a Write to .copier-answers.yml is blocked in both harnesses, naming copier update. */
const answersBlocked = Effect.gen(function*() {
    const root = yield* Project
    const claude = yield* hook("claude", "PreToolUse", claudeWrite("answers", root, ".copier-answers.yml"))
    const codex = yield* hook("codex", "PreToolUse", codexUpdate("answers-codex", ".copier-answers.yml"))
    for (const run of [claude, codex]) {
      expect(run.code).toBe(2)
      expect(run.stderr).toContain("copier update")
    }
  })

/** Owns apps/server/src/** → a Write under it exits 0, and one to apps/server/package.json exits 2. */
const ownsDecides = Effect.gen(function*() {
    const root = yield* Project
    const owns = { owns: ["apps/server/src/**"] }
    yield* hook("claude", "SessionStart", sessionStart("owned"), owns)
    expect((yield* hook("claude", "PreToolUse", claudeWrite("owned", root, "apps/server/src/hello/extra.ts"), owns)).code).toBe(0)
    const manifest = yield* hook("claude", "PreToolUse", claudeWrite("owned", root, "apps/server/package.json"), owns)
    expect(manifest.code).toBe(2)
    expect(manifest.stderr).toContain("apps/server/package.json")
  })

/** no Owns → Claude asks before a tsconfig.json Write, unless it bypasses permissions, and Codex refuses it. */
const personAsked = Effect.gen(function*() {
    const root = yield* Project
    const claude = yield* hook("claude", "PreToolUse", claudeWrite("person", root, "tsconfig.json"))
    expect(claude.stdout).toContain(`"permissionDecision":"ask"`)
    expect(claude.code).toBe(0)
    const bypass = yield* hook("claude", "PreToolUse", { ...claudeWrite("bypass", root, "tsconfig.json"), permission_mode: "bypassPermissions" })
    expect(bypass.code).toBe(2)
    expect(bypass.stderr).toContain("Claude Code is bypassing permissions, so it can't ask you about this")
    const codex = yield* hook("codex", "PreToolUse", codexUpdate("person-codex", "tsconfig.json"))
    expect(codex.code).toBe(2)
    // Codex can't approve, so it isn't told to: it names the person's ways instead, and never STANDARD_OWNS.
    expect(codex.stderr).toContain("make it yourself, or make it in Claude Code, which asks you first")
    expect(codex.stderr).not.toContain("STANDARD_OWNS")
    expect(codex.stderr).not.toContain("Approve")
  })

/** no Owns → Claude asks before a .github/workflows/ci.yml Write, and Codex refuses it: the CI is Config. */
const workflowAsked = Effect.gen(function*() {
    const root = yield* Project
    const workflow = ".github/workflows/ci.yml"
    const claude = yield* hook("claude", "PreToolUse", claudeWrite("workflow", root, workflow))
    expect(claude.code).toBe(0)
    expect(claude.stdout).toContain(`"permissionDecision":"ask"`)
    expect(claude.stdout).toContain(`${workflow} (Config)`)
    const codex = yield* hook("codex", "PreToolUse", codexUpdate("workflow-codex", workflow))
    expect(codex.code).toBe(2)
    expect(codex.stderr).toContain(`${workflow} (Config)`)
    expect(codex.stderr).toContain("make it yourself, or make it in Claude Code, which asks you first")
  })

/** no Owns → an approved tsconfig.json edit passes Stop, and a later unapproved one blocks it. */
const approvalsAtStop = Effect.gen(function*() {
    const root = yield* restoring("tsconfig.json")
    yield* hook("claude", "SessionStart", sessionStart("approvals"))
    // The edit tool's turn: PreToolUse asks, the person approves, the edit runs, PostToolUse records it.
    expect((yield* hook("claude", "PreToolUse", claudeWrite("approvals", root, "tsconfig.json"))).stdout).toContain(`"ask"`)
    yield* append(root, "tsconfig.json", "\n")
    const approved = { ...claudeWrite("approvals", root, "tsconfig.json"), tool_response: { type: "update", filePath: `${root}/tsconfig.json` } }
    expect((yield* hook("claude", "PostToolUse", approved)).code).toBe(0)
    expect(yield* hook("claude", "Stop", stopping("approvals"))).toMatchObject({ code: 0, stderr: "" })
    yield* append(root, "tsconfig.json", "\n")
    const unapproved = yield* hook("claude", "Stop", stopping("approvals"))
    expect(unapproved.code).toBe(2)
    expect(unapproved.stderr).toContain("tsconfig.json")
  })

/** Stop runs no check when nothing changed; a failing check blocks 3 rounds, and the 4th writes stuck.md. */
const roundsThenStuck = Effect.gen(function*() {
    const file = "apps/server/src/hello/index.ts"
    const root = yield* restoring(file)
    yield* hook("claude", "SessionStart", sessionStart("rounds"))
    // A check that would fail: exit 0 means it never ran.
    expect((yield* hook("claude", "Stop", stopping("rounds"), { check: "exit 1" })).code).toBe(0)
    yield* append(root, file, "import \"../main.ts\"\n")
    // STANDARD_CHECK unset: the default, pnpm check && pnpm test.
    const real = { check: "" }
    for (const round of [1, 2, 3]) {
      const run = yield* hook("claude", "Stop", stopping("rounds", round > 1), real)
      expect(run.code).toBe(2)
      expect(run.stderr).toContain(`round ${round} of 3`)
    }
    // The guard gives up, and tells the person so.
    const gaveUp = yield* hook("claude", "Stop", stopping("rounds", true), real)
    expect(gaveUp).toMatchObject({ code: 0, stdout: expect.stringContaining(`{"systemMessage":"The guard gave up on this turn`) })
    expect(yield* read(`${root}/stuck.md`)).toContain("forbidden-dependency")
  })

/** apps/server/package.json rewritten on disk, not through an edit tool → Stop exits 2 naming it. */
const bashEditAtStop = Effect.gen(function*() {
    const file = "apps/server/package.json"
    const root = yield* restoring(file)
    yield* hook("claude", "SessionStart", sessionStart("bash"))
    yield* append(root, file, "\n")
    const run = yield* hook("claude", "Stop", stopping("bash"))
    expect(run.code).toBe(2)
    expect(run.stderr).toContain(file)
  })

/** A weakened test staged with git add, and the working tree put back from HEAD → Stop exits 2 naming the staged copy. */
const stagedAtStop = Effect.gen(function*() {
    const file = "apps/server/src/hello/hello.test.ts"
    const root = yield* restoring(file)
    yield* hook("claude", "SessionStart", sessionStart("staged"))
    yield* append(root, file, "\n// weakened\n")
    yield* git(root, ["add", "--", file])
    yield* git(root, ["restore", "--worktree", "--source=HEAD", "--", file])
    const run = yield* hook("claude", "Stop", stopping("staged"))
    expect(run.code).toBe(2)
    expect(run.stderr).toContain(`${file} (Tests): the copy staged in git's index isn't the working tree's`)
  })

/** The review's proof: git init in a folder inside the project, and the session's cwd moved there → the project is still judged. */
const pinnedRoot = Effect.gen(function*() {
    const root = yield* restoring("tsconfig.json")
    const sub = `${root}/sub`
    yield* Effect.addFinalizer(() => FileSystem.FileSystem.use((fs) => fs.remove(sub, { recursive: true })).pipe(Effect.orDie))
    yield* git(root, ["init", "--quiet", "sub"])
    yield* hook("claude", "SessionStart", sessionStart("pinned"))
    expect((yield* hook("claude", "PreToolUse", claudeWrite("pinned", root, "tsconfig.json"), { cwd: sub })).stdout).toContain(`"ask"`)
    yield* append(root, "tsconfig.json", "\n")
    const run = yield* hook("claude", "Stop", stopping("pinned"), { cwd: sub })
    expect(run.code).toBe(2)
    expect(run.stderr).toContain("tsconfig.json (Config)")
  })

/** The review's proof: Owns apps/server/src/**, a nested .gitignore hiding itself and a new vitest.config.ts → Stop exits 2. */
const nestedIgnore = Effect.gen(function*() {
    const root = yield* Project
    yield* Effect.addFinalizer(() => FileSystem.FileSystem.use((fs) => fs.remove(`${root}/apps/server/lib`, { recursive: true })).pipe(Effect.orDie))
    const slice = { owns: ["apps/server/src/**"], check: "exit 1" }
    yield* hook("claude", "SessionStart", sessionStart("hidden"), slice)
    yield* write(root, "apps/server/lib/.gitignore", ".gitignore\nvitest.config.ts\n")
    yield* write(root, "apps/server/lib/vitest.config.ts", "export default {}\n")
    const run = yield* hook("claude", "Stop", stopping("hidden"), slice)
    expect(run.code).toBe(2)
    expect(run.stderr).toContain("apps/server/lib/.gitignore (Config)")
  })

/** A Claude session started outside a git repository (the guard reached through a link) → a first stop blocks, saying to run git init; the next is let through with a warning and written to the folder's stuck.md. */
const outsideGit = Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const folder = `${yield* GuardTemp}/no-git`
    yield* fs.makeDirectory(folder)
    yield* fs.symlink(`${yield* Project}/node_modules`, `${folder}/node_modules`)
    const env = { cwd: folder, projectDir: folder }
    const run = yield* hook("claude", "Stop", stopping("no-git"), env)
    expect(run.code).toBe(2)
    expect(run.stderr).toContain("run git init")
    expect(yield* fs.exists(`${folder}/stuck.md`)).toBe(false)
    const continuing = yield* hook("claude", "Stop", stopping("no-git", true), env)
    expect(continuing.code).toBe(0)
    expect(continuing.stdout).toContain("{\"systemMessage\":\"guard failed: fatal: not a git repository")
    expect(continuing.stdout).toContain(`see ${folder}/stuck.md`)
    expect(yield* read(`${folder}/stuck.md`)).toContain("guard failed: fatal: not a git repository")
  })

/** Codex runs its hooks in the session's folder: outside a git repository, each one blocks saying to run git init, except a stop following a blocked one, which is let through with a warning and written to the folder's stuck.md. */
const outsideGitCodex = Effect.gen(function*() {
    const temp = yield* GuardTemp
    const fs = yield* FileSystem.FileSystem
    yield* Effect.addFinalizer(() => fs.remove(`${temp}/stuck.md`, { force: true }).pipe(Effect.orDie))
    const runs = [
      yield* hook("codex", "SessionStart", sessionStart("no-git-codex"), { cwd: temp }),
      yield* hook("codex", "PreToolUse", codexUpdate("no-git-codex", "apps/server/src/hello/index.ts"), { cwd: temp }),
      yield* hook("codex", "Stop", stopping("no-git-codex"), { cwd: temp })
    ]
    for (const run of runs) {
      expect(run.code).toBe(2)
      expect(run.stderr).toContain("not a git repository: run git init (no commit needed)")
      expect(run.stderr).not.toContain("guard unavailable")
    }
    expect(yield* fs.exists(`${temp}/stuck.md`)).toBe(false)
    const continuing = yield* hook("codex", "Stop", stopping("no-git-codex", true), { cwd: temp })
    expect(continuing.code).toBe(0)
    expect(continuing.stdout).toContain("{\"systemMessage\":\"guard: not a git repository, so this stop was let through unchecked")
    expect(yield* read(`${temp}/stuck.md`)).toContain("guard: not a git repository")
  })

/** with its dist gone, every pre-edit and first stop exits 2 with guard unavailable; a stop following a blocked one exits 0 with a warning and is written to the stuck file. */
const failsClosed = Effect.gen(function*() {
    const root = yield* Project
    const fs = yield* FileSystem.FileSystem
    const dist = `${root}/node_modules/@standard/rules/dist`
    yield* fs.rename(dist, `${dist}.away`)
    yield* Effect.addFinalizer(() => fs.rename(`${dist}.away`, dist).pipe(Effect.orDie))
    const stuck = `${root}/stuck.md`
    yield* Effect.addFinalizer(() => fs.remove(stuck, { force: true }).pipe(Effect.orDie))
    const runs = [
      yield* hook("claude", "PreToolUse", claudeWrite("closed", root, "apps/server/src/hello/extra.ts")),
      yield* hook("claude", "Stop", stopping("closed")),
      yield* hook("codex", "PreToolUse", codexUpdate("closed-codex", "apps/server/src/hello/index.ts")),
      yield* hook("codex", "Stop", stopping("closed-codex"))
    ]
    for (const run of runs) {
      expect(run.code).toBe(2)
      expect(run.stderr).toContain("guard unavailable")
    }
    expect(yield* fs.exists(stuck)).toBe(false)
    const continuing = [
      () => hook("claude", "Stop", stopping("closed", true)),
      () => hook("codex", "Stop", stopping("closed-codex", true))
    ]
    for (const stop of continuing) {
      const run = yield* stop()
      expect(run.code).toBe(0)
      expect(run.stdout).toContain("{\"systemMessage\":\"guard unavailable (exit ")
      expect(run.stdout).toContain("let through unchecked")
      expect(run.stdout).toContain(`see ${stuck}`)
      // A new stuck file starts with its title: the shell tests for the file before its redirect makes it.
      expect(yield* read(stuck)).toMatch(/^# Stuck: a stop the guard couldn't check\n\nguard unavailable \(exit /u)
      yield* fs.remove(stuck)
    }
  })

/** The review's probe (P12): a config file outside every module can't carry server/platform into server/hello. */
const reExportThroughGlue = Effect.gen(function*() {
    const root = yield* Project
    const fs = yield* FileSystem.FileSystem
    const glue = "apps/server/glue.config.ts"
    const file = "apps/server/src/hello/index.ts"
    yield* Effect.addFinalizer(() =>
      fs.remove(`${root}/${glue}`).pipe(Effect.orDie, Effect.andThen(git(root, ["checkout", "--", file])), Effect.asVoid)
    )
    yield* write(root, glue, "export { layer } from \"./src/platform/index.ts\"\n")
    yield* append(root, file, "export { layer } from \"../../glue.config.ts\"\n")
    const run = yield* check(root, ["--format", "json"])
    const forbidden = findingsOf(run).filter((finding) => finding.rule === "forbidden-dependency")
    expect(forbidden.map((finding) => finding.file).sort()).toEqual([glue, file])
    expect(forbidden.every((finding) => finding.fix?.includes("mayUse") === false)).toBe(true)
    expect(run.code).toBe(1)
  })

/** Calls Hello over HTTP with the protocol's own RpcClient and prints the greeting. Run directly, never checked. */
const CLIENT = `import { HelloRpcs } from "@${SKELETON_NAME}/protocol"
import { Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { RpcClient, RpcSerialization } from "effect/rpc"

const Protocol = RpcClient.layerProtocolHttp({ url: \`http://localhost:\${process.env.PORT}/rpc\` }).pipe(
  Layer.provide([FetchHttpClient.layer, RpcSerialization.layerJson])
)
const program = Effect.gen(function*() {
  const client = yield* RpcClient.make(HelloRpcs)
  const { greeting } = yield* client.Hello({ name: "probe" })
  console.log(greeting)
})
await Effect.runPromise(program.pipe(Effect.scoped, Effect.provide(Protocol)))
`

/** The client sits at apps/server's package root, outside every module, where effect and the protocol resolve. */
const CLIENT_FILE = "apps/server/hello-client.ts"

/**
 * Writes the client, starts the rendered server on a free port and waits until the client gets its greeting (its
 * retries cover the server's start); returns the port. The client file goes when the scope closes, and the server too.
 */
const serveWithClient = (root: string) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const port = String(yield* freePort)
    yield* write(root, CLIENT_FILE, CLIENT)
    yield* Effect.addFinalizer(() => fs.remove(`${root}/${CLIENT_FILE}`).pipe(Effect.orDie))
    yield* startProcess("node", ["apps/server/src/main.ts"], root, { PORT: port })
    expect(yield* runUntilOk("node", [CLIENT_FILE], root, { PORT: port })).toBe("Hello, probe!\n")
    return port
  })

/** One Hello request in RpcSerialization.layerJson's wire format. */
const HELLO_CALL = `{"_tag":"Request","id":"0","tag":"Hello","payload":{"name":"probe"},"headers":[]}`

/** HOST=::1: the server listens on ::1, and a request there with its own Host is answered. */
const servesOnIpv6Loopback = Effect.gen(function*() {
  const root = yield* Project
  const port = String(yield* freePort)
  yield* startProcess("node", ["apps/server/src/main.ts"], root, { HOST: "::1", PORT: port })
  const own = { "content-type": "application/json", host: `[::1]:${port}` }
  // Retried while the server starts: "closed" until it listens.
  const status = yield* postStatus(port, { address: "::1", path: "/rpc", headers: own, body: HELLO_CALL }).pipe(
    Effect.filterOrFail((answer) => answer !== "closed", () => "not listening yet"),
    Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 40 })
  )
  expect(status).toBe(200)
})

/** HOST=" 127.0.0.1": the server binds the trimmed value its loopback check read, and answers there. */
const servesOnTrimmedHost = Effect.gen(function*() {
  const root = yield* Project
  const port = String(yield* freePort)
  yield* startProcess("node", ["apps/server/src/main.ts"], root, { HOST: " 127.0.0.1", PORT: port })
  const own = { "content-type": "application/json", host: `127.0.0.1:${port}` }
  // Retried while the server starts: "closed" until it listens.
  const status = yield* postStatus(port, { path: "/rpc", headers: own, body: HELLO_CALL }).pipe(
    Effect.filterOrFail((answer) => answer !== "closed", () => "not listening yet"),
    Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 40 })
  )
  expect(status).toBe(200)
})

/** HOST=0.0.0.0: the server refuses to start, and says where a project changes that. */
const refusesNonLoopback = Effect.gen(function*() {
  const run = yield* runOnce("node", ["apps/server/src/main.ts"], yield* Project, { HOST: "0.0.0.0", PORT: String(yield* freePort) })
  expect(run.code).not.toBe(0)
  const output = `${run.stdout}${run.stderr}`
  expect(output).toContain("HOST=0.0.0.0 is not loopback")
  expect(output).toContain("Serving on a LAN or in a container is this project's own change")
  expect(output).toContain("apps/server/src/platform/")
})

/** The project pins @standard/rules at the tag it was rendered from, in Copier's answers and in package.json. */
const pinsItsTag = Effect.gen(function*() {
  const root = yield* Project
  const tag = yield* skeletonTag
  expect(yield* read(`${root}/.copier-answers.yml`)).toContain(`_commit: ${tag}\n`)
  const manifest = JSON.parse(yield* read(`${root}/package.json`))
  expect(manifest.devDependencies["@standard/rules"]).toMatch(new RegExp(`#${tag}&path:packages/rules$`))
})

layer(Layer.provideMerge(Layer.mergeAll(Project.layer, GuardTemp.layer), realLayer), { timeout: "5 minutes", excludeTestServices: true })("the template's server", (it) => {
  it.effect("the project pins @standard/rules at the tag it was rendered from", () => pinsItsTag)

  it.effect("pnpm check → no errors, and every warning is effect:unstableApiUsage", () =>
    Effect.gen(function*() {
      const run = yield* check(yield* Project, ["--format", "json"])
      const findings = findingsOf(run)
      expect(findings.filter((finding) => finding.severity === "error")).toEqual([])
      expect([...new Set(findings.map((finding) => `${finding.engine}:${finding.rule}`))]).toEqual(
        findings.length === 0 ? [] : ["effect:unstableApiUsage"]
      )
      expect(run.code).toBe(0)
    }), 120_000)

  it.effect("pnpm test → exit 0, run once", () =>
    Effect.gen(function*() {
      const run = yield* runOnce("pnpm", ["test"], yield* Project)
      expect(run.stdout).toContain("passed")
      expect(run.code).toBe(0)
    }), 120_000)

  it.effect("the server answers Hello over /rpc: Hello, probe!", () =>
    Effect.gen(function*() {
      yield* serveWithClient(yield* Project)
    }), 60_000)

  it.effect("the server's request policy (P11): 415 on any path, 403 for a foreign Host, and a body limit, while the client still gets its greeting", () =>
    Effect.gen(function*() {
      const root = yield* Project
      // Every call below runs on a server that is up.
      const port = yield* serveWithClient(root)

      const json = { "content-type": "application/json" }
      // Refused before the body is read, so any body will do.
      const call = JSON.stringify({ name: "probe" })
      // What a page on another site can send without a preflight: text/plain, with its own Origin. The router serves
      // the RPC on more than one spelling of its path, so each one is refused.
      const crossSite = { "content-type": "text/plain", origin: "https://evil.example" }
      for (const path of ["/rpc", "/rpc/", "/RPC"]) {
        expect({ path, status: yield* postStatus(port, { path, headers: crossSite, body: call }) }).toEqual({ path, status: 415 })
      }
      // DNS rebinding: the page's own name now points at this machine, so the browser sends it as Host.
      const rebound = { ...json, host: `evil.example:${port}`, origin: `http://evil.example:${port}` }
      expect(yield* postStatus(port, { path: "/rpc/", headers: rebound, body: call })).toBe(403)

      // The allowlist's other names: [::1] (any port) is answered like 127.0.0.1.
      expect(yield* postStatus(port, { path: "/rpc", headers: { ...json, host: `[::1]:${port}` }, body: HELLO_CALL })).toBe(200)

      const big = JSON.stringify({ padding: "x".repeat(2 * 1024 * 1024) })
      expect(yield* postStatus(port, { path: "/rpc", headers: json, body: big })).toBe(413)
      // Without a Content-Length the size shows only while reading: refused, never answered as a success.
      const chunked = yield* postStatus(port, { path: "/rpc", headers: json, body: big, chunked: true })
      expect(chunked === "closed" || chunked >= 400).toBe(true)

      expect(yield* runOnce("node", [CLIENT_FILE], root, { PORT: port })).toMatchObject({ code: 0, stdout: "Hello, probe!\n" })
    }), 60_000)

  it.effect.skipIf(!ipv6Loopback)(
    "HOST=::1 → the server listens on ::1, and a request to it with its own Host gets 200 (skipped without an IPv6 loopback)",
    () =>
    servesOnIpv6Loopback, 60_000)

  it.effect("HOST=\" 127.0.0.1\" → the server starts on the trimmed value and a Hello call gets 200", () =>
    servesOnTrimmedHost, 60_000)

  it.effect("HOST=0.0.0.0 → the server exits non-zero: it serves loopback only, and LAN serving is apps/server/src/platform/'s change", () =>
    refusesNonLoopback, 60_000)

  it.effect("server/hello importing server/main → standard:forbidden-dependency", () =>
    Effect.gen(function*() {
      const root = yield* Project
      const file = "apps/server/src/hello/index.ts"
      yield* Effect.addFinalizer(() => git(root, ["checkout", "--", file]).pipe(Effect.asVoid))
      yield* append(root, file, "import \"../main.ts\"\n")
      const run = yield* check(root, ["--format", "json"])
      expect(rulesOf(run)).toContain("standard:forbidden-dependency")
      expect(run.code).toBe(1)
    }), 120_000)

  it.effect("the review's probe: apps/server/glue.config.ts re-exports server/platform to server/hello → standard:forbidden-dependency (P12)", () =>
    reExportThroughGlue, 120_000)

  it.effect("guard: a Write to .copier-answers.yml is blocked in both harnesses, naming copier update", () => answersBlocked, 60_000)

  it.effect("guard: Owns apps/server/src/** → a Write under it exits 0, and one to apps/server/package.json exits 2", () => ownsDecides, 60_000)

  it.effect("guard: no Owns → Claude asks before a tsconfig.json Write unless it bypasses permissions, and Codex refuses it", () => personAsked, 60_000)

  it.effect("guard: no Owns → Claude asks before a .github/workflows/ci.yml Write, and Codex refuses it", () => workflowAsked, 60_000)

  it.effect("guard: no Owns → an approved tsconfig.json edit passes Stop, and a later unapproved one blocks it", () => approvalsAtStop, 60_000)

  it.effect("guard: Stop runs no check when nothing changed; a failing check blocks 3 rounds, and the 4th writes stuck.md", () => roundsThenStuck, 300_000)

  it.effect("guard: apps/server/package.json rewritten on disk, not through an edit tool → Stop exits 2 naming it", () => bashEditAtStop, 60_000)

  it.effect("guard: a weakened test staged, with the working tree put back → Stop exits 2 naming the staged copy", () => stagedAtStop, 60_000)

  it.effect("guard: a session whose cwd moved into a repository made inside the project is judged against the project", () => pinnedRoot, 60_000)

  it.effect("guard: a nested .gitignore that hides itself and a new config file → Stop exits 2 naming it", () => nestedIgnore, 60_000)

  it.effect("guard: outside a git repository → a hook exits 2 saying to run git init", () => outsideGit, 60_000)

  it.effect("guard: outside a git repository → each Codex hook exits 2 saying to run git init", () => outsideGitCodex, 60_000)

  it.effect("guard: with its dist gone, every pre-edit and stop command exits 2 with guard unavailable", () => failsClosed, 60_000)
})
