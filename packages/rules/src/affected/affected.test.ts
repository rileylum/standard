import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { GitFailed } from "../platform/index.ts"
import { gitLayer } from "../platform/testing/index.ts"
import { changedFiles, mergeBaseOf } from "./index.ts"

const ROOT = "/repo"

/** A Git whose clone has exactly refs, and whose merge-base names the ref it was given. */
const cloneWith = (refs: ReadonlyArray<string>) =>
  gitLayer({
    hasCommit: (_root, ref) => Effect.succeed(refs.includes(ref)),
    mergeBase: (_root, ref) => Effect.succeed(`base of ${ref}`)
  })
const SHA = "1111111111111111111111111111111111111111"

describe("affected.changedFiles", () => {
  it.effect("is the union of the merge-base diff and the untracked files, with no duplicates", () =>
    Effect.gen(function*() {
      const asked: Array<string> = []
      const layer = gitLayer({
        mergeBase: (root, ref) => {
          asked.push(`mergeBase ${root} ${ref}`)
          return Effect.succeed(SHA)
        },
        changedFiles: (root, from) => {
          asked.push(`changedFiles ${root} ${from}`)
          return Effect.succeed(["src/b.ts", "src/a.ts", "src/new.ts"])
        },
        deletedFiles: (root, from) => {
          asked.push(`deletedFiles ${root} ${from}`)
          return Effect.succeed(["src/z.ts", "src/gone.ts"])
        },
        untracked: () => Effect.succeed(["src/new.ts", "src/c.ts"])
      })
      const result = yield* changedFiles(ROOT).pipe(Effect.provide(layer))
      expect(result).toEqual({
        files: ["src/a.ts", "src/b.ts", "src/c.ts", "src/new.ts"],
        deleted: ["src/gone.ts", "src/z.ts"],
        baseRef: SHA
      })
      expect(asked).toEqual([`mergeBase ${ROOT} main`, `changedFiles ${ROOT} ${SHA}`, `deletedFiles ${ROOT} ${SHA}`])
    }))

  it.effect("measures from the merge-base with the given base", () =>
    Effect.gen(function*() {
      const layer = gitLayer({
        mergeBase: (_root, ref) => Effect.succeed(ref === "develop" ? SHA : "wrong"),
        changedFiles: () => Effect.succeed([]),
        deletedFiles: () => Effect.succeed([]),
        untracked: () => Effect.succeed([])
      })
      expect(yield* changedFiles(ROOT, "develop").pipe(Effect.provide(layer))).toEqual({
        files: [],
        deleted: [],
        baseRef: SHA
      })
    }))

  it.effect("no local base but origin/<base> → measures from origin/<base>; a local base or an origin/ base is used as given", () =>
    Effect.gen(function*() {
      expect(yield* mergeBaseOf(ROOT, "main").pipe(Effect.provide(cloneWith(["origin/main"])))).toBe("base of origin/main")
      expect(yield* mergeBaseOf(ROOT, "main").pipe(Effect.provide(cloneWith(["main", "origin/main"])))).toBe("base of main")
      expect(yield* mergeBaseOf(ROOT, "main").pipe(Effect.provide(cloneWith([])))).toBe("base of main")
      expect(yield* mergeBaseOf(ROOT, "origin/main").pipe(Effect.provide(cloneWith([])))).toBe("base of origin/main")
    }))

  it.effect("a missing repo gives NotAGitRepo", () =>
    Effect.gen(function*() {
      const layer = gitLayer({
        mergeBase: () =>
          Effect.fail(
            new GitFailed({
              args: ["merge-base", "HEAD", "main"],
              message: "fatal: not a git repository (or any of the parent directories): .git"
            })
          )
      })
      const error = yield* Effect.flip(changedFiles(ROOT).pipe(Effect.provide(layer)))
      expect(error._tag).toBe("NotAGitRepo")
    }))

  it.effect("any other git failure stays GitFailed", () =>
    Effect.gen(function*() {
      const layer = gitLayer({
        mergeBase: () =>
          Effect.fail(new GitFailed({ args: ["merge-base", "HEAD", "nope"], message: "fatal: Not a valid object name nope" }))
      })
      const error = yield* Effect.flip(changedFiles(ROOT, "nope").pipe(Effect.provide(layer)))
      expect(error._tag).toBe("GitFailed")
    }))
})
