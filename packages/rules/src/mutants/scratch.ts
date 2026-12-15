import { join } from "node:path"
import { Cause, Console, Effect, Exit, Option, Schema, Scope } from "effect"
import { Files, Git, Process } from "../platform/index.ts"
import type { ProcessResult } from "../platform/index.ts"
import { MutantsFailed } from "./model.ts"
import type { Children } from "./scope.ts"
import { oneLine } from "./text.ts"

/**
 * Where mutants run: a clone of the repository at a commit, in a temporary folder, with its own install. The clone has
 * a .git of its own, with no remote, no reflog and hooks from an empty folder, so what is done in it, by mutants or by
 * a test, stays in it through git: there is no remote to push to, and no hook of the project's or the user's runs. A
 * test that pushes by path to the project's repository still can, as it can write any file the user can.
 */

const LOCKFILE = "pnpm-lock.yaml"

const LOCKFILE_ADVICE = `update and commit ${LOCKFILE}`

/**
 * How long the clone's install may take before it and what it started are stopped. An offline install from the store
 * takes seconds; one that is still running after this is stuck, and the run can't go on without it.
 */
const INSTALL_LIMIT = "30 minutes"

/** The clone couldn't be put back as HEAD has it, so a run in it now could be judged by what an earlier one left. */
class NotPutBack extends Schema.TaggedError<NotPutBack>()("NotPutBack", { message: Schema.String }) {}

/** What removing a folder ended in, on one line. */
const whyNot = (cause: Cause.Cause<unknown>): string => {
  const error = Cause.squash(cause)
  return oneLine(error instanceof Error ? error.message : String(error))
}

/**
 * A temporary folder that the project's tests can write in, removed when the scope closes. One that can't be removed
 * stays, and stderr names it: a test that is cut short can leave a read-only folder in it, and that mustn't cost the
 * report.
 */
export const folderForTests = Effect.gen(function*() {
  const files = yield* Files
  const { folder } = yield* Effect.acquireRelease(
    Effect.gen(function*() {
      const own = yield* Scope.make()
      return { own, folder: yield* files.tempDirectory.pipe(Scope.provide(own)) }
    }),
    ({ folder, own }) =>
      Scope.close(own, Exit.void).pipe(
        Effect.catchCause((cause) => Console.error(`couldn't remove ${folder}, so it is left: ${whyNot(cause)}`))
      )
  )
  return folder
})

/**
 * git in a clone, with its .git and work tree named, so a test that removes or moves the clone's .git can't send git to
 * a repository above it; hooks and fsmonitor are off, whatever the clone's config says by then.
 */
const git = Effect.fnUntraced(function*(folder: string, args: ReadonlyArray<string>) {
  const own = [`--git-dir=${join(folder, ".git")}`, `--work-tree=${folder}`, "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"]
  const result = yield* (yield* Process).run("git", [...own, "--literal-pathspecs", ...args], folder)
  return result.code === 0
    ? result.stdout
    : yield* new MutantsFailed({ message: `git ${args.join(" ")}: ${oneLine(result.stderr)}` })
})

/**
 * A clone of the project's repository into folder, at commit, and nothing more of it: no remote, so nothing in it can
 * push to the project's remote, hooks from an empty folder of its own, so the user's global hooks don't run in it, and
 * no reflog, so the project's own history of its branches stays out. The objects are copied, not linked, and the clone
 * takes no template, so it has only what git makes.
 */
const cloneInto = Effect.fnUntraced(function*(root: string, folder: string, commit: string) {
  const args = ["-c", "core.hooksPath=/dev/null", "clone", "--quiet", "--template=", "--no-hardlinks", "--no-checkout", "--", root, folder]
  const cloned = yield* (yield* Process).run("git", args, root)
  if (cloned.code !== 0) {
    return yield* new MutantsFailed({ message: `git clone: ${oneLine(cloned.stderr)}` })
  }
  const hooks = join(folder, ".git", "hooks")
  yield* (yield* Files).privateFolder(hooks)
  yield* git(folder, ["config", "core.hooksPath", hooks])
  yield* git(folder, ["remote", "remove", "origin"])
  yield* git(folder, ["checkout", "--quiet", "--detach", commit])
  yield* git(folder, ["reflog", "expire", "--expire=now", "--all"])
})

const PNPM_ERROR = /ERR_PNPM_|ELIFECYCLE|\berror\b/iu

/**
 * What pnpm says went wrong. It prints that on stdout, from the first line that names an error on (or else the last
 * few), after its progress; a script it ran can use stderr. A lockfile that doesn't match package.json gets the advice.
 */
const pnpmError = ({ stderr, stdout }: ProcessResult): string => {
  const lines = stdout.split("\n").filter((line) => line.trim() !== "")
  const first = lines.findIndex((line) => PNPM_ERROR.test(line))
  const said = oneLine([...lines.slice(first === -1 ? -3 : first), stderr].join("\n"))
  return /ERR_PNPM_(?:OUTDATED|LOCKFILE)/u.test(said) ? `${said}; ${LOCKFILE_ADVICE}` : said
}

/**
 * Installs the commit's own lockfile from the project's store, with the project's pnpm settings: no flag here lets a
 * script run that the project's own install wouldn't. The store is named because pnpm picks one by the disk a project
 * is on, and the temporary folder can be on another, whose store is empty. The reporter is, because `pnpm -s` would
 * pass its silence on. The packages are copied from the store, not linked: on the store's disk pnpm would hard-link
 * them, and a test that writes into a dependency in the clone would change the store, and every project linked to it.
 */
const install = Effect.fnUntraced(function*(children: Children, root: string, folder: string, commit: string) {
  const process = yield* Process
  const store = yield* process.run("pnpm", ["store", "path"], root)
  if (store.code !== 0) {
    return yield* new MutantsFailed({ message: `pnpm store path failed: ${pnpmError(store)}` })
  }
  const args = [
    "install",
    "--offline",
    "--frozen-lockfile",
    "--reporter=append-only",
    "--package-import-method=copy",
    `--store-dir=${store.stdout.trim()}`
  ]
  const ended = yield* children.run("pnpm", args, folder).pipe(Effect.timeoutOption(INSTALL_LIMIT))
  if (Option.isNone(ended)) {
    return yield* new MutantsFailed({ message: `pnpm install in the scratch clone of ${commit} was stopped after ${INSTALL_LIMIT}` })
  }
  const installed = ended.value
  if (installed.code !== 0) {
    return yield* new MutantsFailed({ message: `pnpm install failed in the scratch clone of ${commit}: ${pnpmError(installed)}` })
  }
})

/** The paths `git status --porcelain -z` names: what differs from HEAD, or is new and not ignored. */
const statusPaths = (status: string): ReadonlyArray<string> =>
  status.split("\0").filter((entry) => entry.length > 3).map((entry) => entry.slice(3))

/**
 * fallow refuses a clone whose files differ from its commit, and its kills would be judged on what the install made of
 * them: an install that changes a tracked file (a lockfile pnpm rewrites, say) or leaves a file git doesn't ignore is
 * the end of the run. git's ignored files, node_modules among them, don't count.
 */
const checkInstalled = Effect.fnUntraced(function*(folder: string) {
  const changed = statusPaths(yield* git(folder, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]))
  if (changed.length > 0) {
    return yield* new MutantsFailed({ message: `the install changed tracked files: ${changed.map((path) => oneLine(path)).join(", ")}; ${LOCKFILE_ADVICE}` })
  }
})

/** A scratch clone: its folder, the commit it is at, and what its install made that git ignores. */
export interface Scratch {
  readonly folder: string
  readonly commit: string
  /** The paths, relative to the clone, of the files and folders git ignores right after the install: node_modules. */
  readonly installed: ReadonlyArray<string>
}

/**
 * The files and folders git ignores in the clone, a folder as one path ending in "/". Read right after the install,
 * before any test runs, they are what the install made.
 */
const ignoredIn = Effect.fnUntraced(function*(folder: string) {
  const listed = yield* git(folder, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"])
  return listed.split("\0").filter((path) => path !== "")
})

/**
 * A clone of the commit, installed, and removed when the scope closes: after the report, a failure or an interrupt.
 * name tells one run's clones apart. Gives the clone's real path, which is how vitest names the files in it.
 */
export const scratch = Effect.fnUntraced(function*(children: Children, root: string, commit: string, name: "head" | "base") {
  const files = yield* Files
  const short = commit.slice(0, 7)
  if (Option.isNone(yield* (yield* Git).show(root, commit, LOCKFILE))) {
    const advice = name === "head" ? `commit ${LOCKFILE}: ` : ""
    return yield* new MutantsFailed({ message: `${advice}${short} has no ${LOCKFILE}, and its scratch clone is installed from that` })
  }
  const folder = join(yield* files.realPath(yield* folderForTests), `standard-mutants-${name}`)
  yield* cloneInto(root, folder, commit).pipe(
    Effect.mapError(({ message }) => new MutantsFailed({ message: `scratch clone failed: ${message}` }))
  )
  yield* install(children, root, folder, short)
  yield* checkInstalled(folder)
  const made: Scratch = { folder, commit, installed: yield* ignoredIn(folder) }
  return made
}, Effect.catchTag(["FileError", "GitFailed", "ProcessFailed"], (error) => Effect.fail(new MutantsFailed({ message: `scratch clone failed: ${error.message}` }))))

/** A path as a pattern of git's that matches it alone, from the top of the clone. */
const asPattern = (path: string): string => `/${path.replaceAll(/[\\*?[\]!# ]/gu, (char) => `\\${char}`)}`

/**
 * Puts the clone's files back as its commit has them, before a run: no file that a test made, changed or removed
 * reaches the next, even one that git ignores, since a test can make git ignore a file (in .git/info/exclude, say).
 * What the install made (node_modules) stays as it is.
 */
export const reset = ({ commit, folder, installed }: Scratch) =>
  Effect.gen(function*() {
    yield* git(folder, ["read-tree", "--reset", "-u", commit])
    yield* git(folder, ["clean", "-ffdx", "--quiet", ...installed.flatMap((path) => ["-e", asPattern(path)])])
  }).pipe(
    Effect.catchTag(["MutantsFailed", "ProcessFailed"], ({ message }) =>
      Effect.fail(new NotPutBack({ message: `the scratch clone couldn't be put back: ${message}` })))
  )

/**
 * What git says of a clone that a test can change: its refs, where HEAD is, its own config and the files of .git/info
 * (exclude, which makes git ignore files, among them), each by its hash; or, when git couldn't say, why not.
 */
interface GitState {
  readonly refs: ReadonlyMap<string, string>
  readonly head: string
  readonly config: ReadonlyMap<string, string>
  readonly info: ReadonlyMap<string, string>
  readonly unreadable?: string
}

/** The files under the clone's .git/info, each by its hash: none when there is no such folder, as after a clone. */
const infoOf = Effect.fnUntraced(function*(folder: string) {
  const files = yield* Files
  const info = join(folder, ".git", "info")
  if (!(yield* files.exists(info))) {
    return new Map<string, string>()
  }
  const hashed = yield* Effect.forEach(yield* files.list(info), (name) =>
    Effect.map(files.hash(join(info, name)), (hash) => [`.git/info/${name}`, hash] as const))
  return new Map(hashed)
})

const pairs = (text: string, separator: string): ReadonlyMap<string, string> =>
  new Map(text.split("\n").filter((line) => line !== "").map((line) => {
    const at = line.indexOf(separator)
    return at === -1 ? [line, ""] : [line.slice(0, at), line.slice(at + 1)]
  }))

/** The clone's git state now. */
export const gitState = Effect.fnUntraced(function*({ folder }: Scratch) {
  const refs = pairs(yield* git(folder, ["for-each-ref", "--format=%(refname) %(objectname)"]), " ")
  const head = [
    (yield* git(folder, ["rev-parse", "HEAD"])).trim(),
    (yield* (yield* Process).run("git", [`--git-dir=${join(folder, ".git")}`, "symbolic-ref", "--quiet", "HEAD"], folder)).stdout.trim()
  ].join(" ").trim()
  const config = pairs(yield* git(folder, ["config", "--local", "--list"]), "=")
  const state: GitState = { refs, head, config, info: yield* infoOf(folder) }
  return state
}, Effect.catchTag(["MutantsFailed", "ProcessFailed", "FileError"], ({ message }) =>
  Effect.succeed<GitState>({ refs: new Map(), head: "", config: new Map(), info: new Map(), unreadable: message })))

/** What changed in one map: each name added, removed or changed. */
const changesIn = (kind: string, before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): ReadonlyArray<string> => {
  const names = [...new Set([...before.keys(), ...after.keys()])].sort()
  return names.flatMap((name) => {
    const [was, is] = [before.get(name), after.get(name)]
    if (was === is) {
      return []
    }
    return [`${kind} ${oneLine(name)} ${was === undefined ? "added" : is === undefined ? "removed" : "changed"}`]
  })
}

/**
 * What the tests changed in the clone's git state, between before and after, for a warning: none when nothing did. A
 * state that couldn't be read is a change too.
 */
export const gitStateChanges = (before: GitState, after: GitState): ReadonlyArray<string> => {
  const unreadable = before.unreadable ?? after.unreadable
  if (unreadable !== undefined) {
    return [`its git state couldn't be read: ${oneLine(unreadable)}`]
  }
  return [
    ...changesIn("ref", before.refs, after.refs),
    ...(before.head === after.head ? [] : ["HEAD moved"]),
    ...changesIn("config", before.config, after.config),
    ...changesIn("file", before.info, after.info)
  ]
}
