import { afterEach, expect, layer } from "@effect/vitest"
import { vi } from "vitest"
import { Cause, Effect, Exit, FileSystem, Path, Schedule } from "effect"
import { realLayer, runOnce, runUntilOk, startProcess } from "./index.ts"

/**
 * The helpers that run a rendered project's commands (runOnce, runUntilOk, startProcess) start them with Claude
 * Code's and Codex's agent markers and the guard settings removed, NO_COLOR=1, and the caller's own pairs on top;
 * startProcess spawns the command itself, so a missing one fails at spawn.
 * Real processes in a real temp folder; the parent's environment is stubbed.
 */

/** The variables a project's command must never see: std-env's agent markers, Codex's sandbox network marker and a medrengard child's guard settings. */
const removed = [
  "AI_AGENT",
  "CLAUDECODE",
  "CLAUDE_CODE",
  "CODEX_SANDBOX",
  "CODEX_SANDBOX_NETWORK_DISABLED",
  "CODEX_THREAD_ID",
  "STANDARD_OWNS",
  "STANDARD_CHECK",
  "STANDARD_STUCK",
  "STANDARD_STOP_ROUNDS"
]

/** Every name the child prints, as NAME=${NAME-unset}. */
const printed = [...removed, "NO_COLOR", "FORCE_COLOR", "CI", "PORT"]

const script = printed.map((name) => `echo ${name}=\${${name}-unset}`).join("; ")

/** What the child sees with only the stubbed parent environment: every listed name unset, NO_COLOR=1, FORCE_COLOR kept. */
const asOnCi = {
  ...Object.fromEntries(removed.map((name) => [name, "unset"])),
  NO_COLOR: "1",
  FORCE_COLOR: "1",
  CI: "unset",
  PORT: "unset"
}

const parse = (stdout: string): Record<string, string> =>
  Object.fromEntries(
    stdout.trim().split("\n").map((line) => {
      const at = line.indexOf("=")
      return [line.slice(0, at), line.slice(at + 1)]
    })
  )

const stubParent = () => {
  for (const name of removed) {
    vi.stubEnv(name, name === "CLAUDECODE" || name === "CLAUDE_CODE" ? "1" : "x")
  }
  vi.stubEnv("FORCE_COLOR", "1")
  vi.stubEnv("CI", undefined)
  vi.stubEnv("PORT", undefined)
}

const tempDir = Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  return yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "standard-skeleton-env-" }))
}).pipe(Effect.orDie)

afterEach(() => {
  vi.unstubAllEnvs()
})

layer(realLayer, { excludeTestServices: true })("a rendered project's commands run as on CI", (it) => {
  it.effect("runOnce removes the agent and guard variables and sets NO_COLOR=1", () =>
    Effect.scoped(Effect.gen(function*() {
      stubParent()
      const run = yield* runOnce("sh", ["-c", script], yield* tempDir)
      expect(run.code).toBe(0)
      expect(parse(run.stdout)).toEqual(asOnCi)
    })))

  it.effect("runOnce keeps a caller's CI=true", () =>
    Effect.scoped(Effect.gen(function*() {
      stubParent()
      const run = yield* runOnce("sh", ["-c", script], yield* tempDir, { CI: "true" })
      expect(parse(run.stdout)).toEqual({ ...asOnCi, CI: "true" })
    })))

  it.effect("runUntilOk removes the agent and guard variables and sets NO_COLOR=1", () =>
    Effect.scoped(Effect.gen(function*() {
      stubParent()
      const stdout = yield* runUntilOk("sh", ["-c", script], yield* tempDir, {})
      expect(parse(stdout)).toEqual(asOnCi)
    })))

  it.effect("startProcess removes them too and keeps a caller's PORT", () =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      stubParent()
      const out = yield* Effect.scoped(Effect.gen(function*() {
        const dir = yield* tempDir
        const file = path.join(dir, "out")
        // Written whole, then moved: out exists only once it is complete.
        yield* startProcess("sh", ["-c", `{ ${script}; } > out.tmp && mv out.tmp out && exec sleep 60`], dir, { PORT: "1" })
        return yield* fs.readFileString(file).pipe(
          Effect.retry({ schedule: Schedule.spaced("50 millis"), times: 100 }),
          Effect.orDie
        )
      }))
      expect(parse(out)).toEqual({ ...asOnCi, PORT: "1" })
    }))

  it.effect("startProcess fails at spawn when the command is missing, and names it", () =>
    Effect.scoped(Effect.gen(function*() {
      // As ui.real.test.ts starts vite, in a folder with no node_modules.
      const exit = yield* Effect.exit(startProcess("node_modules/.bin/vite", ["--port", "1"], yield* tempDir, {}))
      const defects = Exit.isFailure(exit) ? exit.cause.reasons.filter(Cause.isDieReason).map((reason) => String(reason.defect)) : []
      expect(defects).toEqual([expect.stringMatching(/NotFound: ChildProcess\.spawn \(node_modules\/\.bin\/vite --port 1\)/u)])
    })))
})
