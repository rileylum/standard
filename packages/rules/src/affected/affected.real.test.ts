import { describe, expect, it } from "@effect/vitest"
import { Effect, FileSystem } from "effect"
import { copyFixture, realLayer } from "../../test/support/index.ts"
import { Files, Process } from "../platform/index.ts"
import { changedFiles } from "./index.ts"

const run = (root: string, args: ReadonlyArray<string>) =>
  Effect.gen(function*() {
    const process = yield* Process
    const result = yield* process.run("git", args, root)
    expect(result.code, result.stderr).toBe(0)
    return result.stdout.trim()
  })

const commit = ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "commit"]

describe("affected.changedFiles on a real repo", () => {
  it.effect("a branch with one committed change and one untracked file gives both, from the merge-base", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      const files = yield* Files
      const mainSha = yield* run(root, ["rev-parse", "HEAD"])

      yield* run(root, ["switch", "--quiet", "-c", "work"])
      yield* files.write(`${root}/src/billing/index.ts`, `${yield* files.read(`${root}/src/billing/index.ts`)}\n`)
      yield* run(root, ["add", "-A"])
      yield* run(root, [...commit, "--quiet", "-m", "change"])
      yield* files.write(`${root}/src/billing/extra.ts`, "export const extra = 1\n")

      // main moves on after the branch point; its change is not the branch's
      yield* run(root, ["switch", "--quiet", "main"])
      yield* files.write(`${root}/src/platform/later.ts`, "export const later = 1\n")
      yield* run(root, ["add", "src/platform/later.ts"])
      yield* run(root, [...commit, "--quiet", "-m", "later on main"])
      yield* run(root, ["switch", "--quiet", "work"])

      expect(yield* changedFiles(root)).toEqual({
        files: ["src/billing/extra.ts", "src/billing/index.ts"],
        deleted: [],
        baseRef: mainSha
      })
    }).pipe(Effect.provide(realLayer)))

  it.effect("a file deleted on the branch is in deleted, not files; a renamed one counts under its new path", () =>
    Effect.gen(function*() {
      const root = yield* copyFixture("clean")
      const files = yield* Files
      yield* files.write(`${root}/src/billing/extra.ts`, "export const extra = 1\n")
      yield* files.write(`${root}/src/billing/moved.ts`, "export const moved = 1\n")
      yield* run(root, ["add", "-A"])
      yield* run(root, [...commit, "--quiet", "-m", "two more files"])
      yield* run(root, ["switch", "--quiet", "-c", "work"])
      yield* run(root, ["rm", "--quiet", "src/billing/extra.ts"])
      yield* run(root, ["mv", "src/billing/moved.ts", "src/billing/renamed.ts"])
      yield* run(root, [...commit, "--quiet", "-m", "delete one, rename one"])

      const changed = yield* changedFiles(root)
      expect(changed.files).toEqual(["src/billing/renamed.ts"])
      expect(changed.deleted).toEqual(["src/billing/extra.ts"])
    }).pipe(Effect.provide(realLayer)))

  it.effect("a folder outside any repo gives NotAGitRepo", () =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "standard-norepo-" })
      const error = yield* Effect.flip(changedFiles(dir))
      expect(error._tag).toBe("NotAGitRepo")
    }).pipe(Effect.provide(realLayer)))
})
