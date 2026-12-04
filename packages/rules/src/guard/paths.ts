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
