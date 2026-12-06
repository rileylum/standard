import { dirname, isAbsolute, join, relative, resolve } from "node:path"
import { Effect, Option } from "effect"
import { Files } from "../platform/index.ts"
import type { FileError } from "../platform/index.ts"

/**
 * The path with every symbolic link resolved, also for a file that doesn't exist yet: its nearest existing folder is
 * resolved and the rest kept. A harness may name a file through a linked folder while git names the root by its real
 * path; both sides are compared in this form.
 */
export const canonical = (path: string): Effect.Effect<string, FileError, Files> =>
  Effect.gen(function*() {
    const files = yield* Files
    const rest: Array<string> = []
    let at = resolve(path)
    while (!(yield* files.exists(at)) && dirname(at) !== at) {
      rest.unshift(at.slice(dirname(at).length).replace(/^\//u, ""))
      at = dirname(at)
    }
    const real = (yield* files.exists(at)) ? yield* files.realPath(at) : at
    return rest.length === 0 ? real : join(real, ...rest)
  })

/** The path relative to root, '/'-separated, or none when it lies outside root. */
export const under = (root: string, path: string): Option.Option<string> => {
  const rel = relative(root, path)
  return rel === "" || rel === ".." || rel.startsWith("../") || isAbsolute(rel) ? Option.none() : Option.some(rel)
}

/** The checkout an edit lands in: the root, or a linked worktree under it, and the path as each names it. */
export interface Checkout {
  /** The worktree's real path, or none for the root. */
  readonly worktree: Option.Option<string>
  /** The path relative to the checkout: what the policy and Owns judge. */
  readonly rel: string
  /** What a message names: rel in the root, "<worktree relative to the root>: <rel>" in a worktree. */
  readonly label: string
}

/**
 * The checkout a path (canonical) lands in (design 5.4): the innermost linked worktree under the root that holds it
 * (worktrees as Git.worktrees gives them, innermost first), else the root; none when it lies outside the root.
 */
export const checkoutOf = (root: string, worktrees: ReadonlyArray<string>, path: string): Option.Option<Checkout> =>
  Option.map(under(root, path), (fromRoot) => {
    for (const worktree of worktrees) {
      const rel = under(worktree, path)
      if (Option.isSome(rel)) {
        return { worktree: Option.some(worktree), rel: rel.value, label: `${relative(root, worktree)}: ${rel.value}` }
      }
    }
    return { worktree: Option.none(), rel: fromRoot, label: fromRoot }
  })
