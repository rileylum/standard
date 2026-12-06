import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { Files } from "../platform/index.ts"
import { load, stop } from "./index.ts"
import { CLAUDE_SESSION as ID, checkExits, MAP, OWNS, project, put, readState, ROOT, withEnv } from "./testing/index.ts"

const files = {
  "package.json": "{}\n",
  "standard.json": MAP,
  "src/a/index.ts": "export {}\n",
  "src/a/a.test.ts": "expect(x).toBe(1)\n",
  "docs/adr/x.md": "# x\n",
  ".standard/baseline.json": "{\"version\":1,\"counts\":{\"oxlint:curly\":{\"src/a/index.ts\":1}},\"adrs\":{\"oxlint:curly\":\"docs/adr/x.md\"}}\n"
}

const owning = (globs: ReadonlyArray<string>, check = checkExits(), more: Readonly<Record<string, string>> = {}) =>
  Effect.provide(project({ ...files, ...more }, { absolute: { [OWNS]: `${globs.join("\n")}\n` }, check }))
const sliceEnv = () => withEnv({ STANDARD_OWNS: OWNS, STANDARD_CHECK: "pnpm check" })

/** SessionStart: the record made at the start, not lazily. */
const start = load(ID, ROOT, true)
const stopping = () => stop(ID, ROOT, false)

/** What run.ts writes for a continuing stop it lets through unchecked: a new stuck file, and a section added to one. */
const UNCHECKED_REPORT = "guard failed: the check runner broke\nThis stop was let through unchecked: integrity and the check didn't run. " +
  "If a setting is named above, fix it; otherwise run pnpm install, then pnpm check and pnpm test.\n"
const UNCHECKED = `# Stuck: a stop the guard couldn't check\n\n${UNCHECKED_REPORT}`
const SECTION = `## A stop the guard couldn't check\n\n${UNCHECKED_REPORT}`
const EARLIER = "# Stuck: an earlier session\n"
/** The stuck file at the start (none, or one from before), the file at a failing stop, and what that stop says. */
const reported: ReadonlyArray<readonly [string, string | undefined, string, string]> = [
  ["only a stop let through unchecked", undefined, UNCHECKED, "Stop blocked (round 1 of 3)"],
  ["a stop let through unchecked and a section the agent wrote", undefined, `${UNCHECKED}\n## I give up\n\nreason\n`, "was written this session"],
  ["a file from before the session and only stops let through unchecked", EARLIER, `${EARLIER}\n${SECTION}\n${SECTION}`, "Stop blocked (round 1 of 3)"],
  ["a file from before the session, the agent's text and a stop let through unchecked", EARLIER, `${EARLIER}\nI give up\n\n${SECTION}`, "was written this session"],
  ["shell: new file, guard unavailable", undefined, `# Stuck: a stop the guard couldn't check\n\nguard unavailable (exit 1)\nThis stop was let through unchecked: integrity and the check didn't run. Run pnpm install, then pnpm check and pnpm test.\n`, "Stop blocked (round 1 of 3)"],
  ["shell: new file, not a git repository, then a second shell section", undefined, `# Stuck: a stop the guard couldn't check\n\nguard: not a git repository\nThis stop was let through unchecked: integrity and the check didn't run. Run git init (no commit needed) for the guard to work.\n\n## A stop the guard couldn't check\n\nguard unavailable (exit 1)\nThis stop was let through unchecked: integrity and the check didn't run. Run pnpm install, then pnpm check and pnpm test.\n`, "Stop blocked (round 1 of 3)"],
  ["shell: earlier file ending in a newline, plus a shell section", EARLIER, `${EARLIER}\n## A stop the guard couldn't check\n\nguard unavailable (exit 1)\nThis stop was let through unchecked: integrity and the check didn't run. Run pnpm install, then pnpm check and pnpm test.\n`, "Stop blocked (round 1 of 3)"],
  ["shell: earlier file with no final newline, plus a shell section", "# Stuck: no newline", `# Stuck: no newline\n\n## A stop the guard couldn't check\n\nguard unavailable (exit 1)\nThis stop was let through unchecked: integrity and the check didn't run. Run pnpm install, then pnpm check and pnpm test.\n`, "Stop blocked (round 1 of 3)"]
]

describe("stop: a stuck file of stops let through unchecked", () => {
  it.effect.each(reported)("%s: only reports aren't a give-up", ([, before, now, says]) =>
    Effect.gen(function*() {
      yield* start
      yield* put("stuck.md", now)
      yield* put("src/a/index.ts", "broken\n")
      // The Block's reason or the Warn's message.
      expect(JSON.stringify(yield* stopping())).toContain(says)
      // Only reports: the file as it is now is recorded as the start's, so later failing stops count rounds as usual.
      expect((yield* readState(ID)).stuck === (yield* (yield* Files).hash(`${ROOT}/stuck.md`))).toBe(says.startsWith("Stop blocked"))
    }).pipe(sliceEnv(), owning(["src/**"], checkExits(1), before === undefined ? {} : { "stuck.md": before })))
})
