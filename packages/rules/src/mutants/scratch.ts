import { dirname, join } from "node:path"
import { Cause, Console, Effect, Exit, FileSystem, Option, Schema, Scope } from "effect"
import type { PlatformError } from "effect"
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

/** pnpm's workspace manifest. */
const WORKSPACE = "pnpm-workspace.yaml"

/**
 * Installs the commit's own lockfile from the project's store, with the project's pnpm settings: no flag here lets a
 * script run that the project's own install wouldn't. The store is named because pnpm picks one by the disk a project
 * is on, and the temporary folder can be on another, whose store is empty. The reporter is, because `pnpm -s` would
 * pass its silence on. The packages are copied from the store, not linked: on the store's disk pnpm would hard-link
 * them, and a test that writes into a dependency in the clone would change the store, and every project linked to it.
 * A commit without a workspace manifest of its own is installed with --ignore-workspace: pnpm would otherwise look for
 * one in the folders above the clone, and with the temporary folder inside another project's workspace, install that.
 */
const install = Effect.fnUntraced(function*(children: Children, root: string, folder: string, commit: string) {
  const process = yield* Process
  const store = yield* process.run("pnpm", ["store", "path"], root)
  if (store.code !== 0) {
    return yield* new MutantsFailed({ message: `pnpm store path failed: ${pnpmError(store)}` })
  }
  const ownWorkspace = yield* (yield* Files).exists(join(folder, WORKSPACE))
  const args = [
    "install",
    "--offline",
    "--frozen-lockfile",
    "--reporter=append-only",
    "--package-import-method=copy",
    `--store-dir=${store.stdout.trim()}`,
    ...(ownWorkspace ? [] : ["--ignore-workspace"])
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

/** An entry of `git status --porcelain=v1 -z`: its two status letters, a space and the path. "??" is a new file. */
const statusEntries = (status: string): ReadonlyArray<{ readonly path: string; readonly untracked: boolean }> =>
  status.split("\0").filter((entry) => entry.length > 3).map((entry) => ({ path: entry.slice(3), untracked: entry.startsWith("??") }))

const NODE_MODULES = /(?:^|\/)node_modules(?:\/|$)/u

const LOCKFILE_PATH = /(?:^|\/)pnpm-lock\.yaml$/u

/**
 * Why the install left the clone dirty, from git status, for the message: each kind of file it changed or made, with
 * its own advice and its own list (review v4-4): the lockfile, other tracked files (a lifecycle script rewriting a
 * committed file, say), files it made under a node_modules that git doesn't ignore, and other files it made. The advice
 * comes first, then each kind's files, cut to its first NAMED, so every kind's advice survives the one-line cut of the
 * error, and no kind's files hide behind another's.
 */
const NAMED = 5

interface DirtyKind {
  readonly advice: string
  readonly what: string
  readonly paths: ReadonlyArray<string>
}

const namesOf = (paths: ReadonlyArray<string>): string => {
  const names = paths.slice(0, NAMED).map((path) => oneLine(path, 200)).join(", ")
  return paths.length > NAMED ? `${names} and ${paths.length - NAMED} more` : names
}

const dirtyInstall = (status: string): Option.Option<string> => {
  const entries = statusEntries(status)
  const tracked = entries.filter(({ untracked }) => !untracked).map(({ path }) => path)
  const made = entries.filter(({ untracked }) => untracked).map(({ path }) => path)
  const kinds: ReadonlyArray<DirtyKind> = [
    { advice: LOCKFILE_ADVICE, what: "it changed the lockfile", paths: tracked.filter((path) => LOCKFILE_PATH.test(path)) },
    {
      advice: "commit the tracked files as the install leaves them, or stop its scripts changing them",
      what: "it changed tracked files",
      paths: tracked.filter((path) => !LOCKFILE_PATH.test(path))
    },
    {
      advice: "add node_modules to .gitignore",
      what: "it made files under node_modules git doesn't ignore",
      paths: made.filter((path) => NODE_MODULES.test(path))
    },
    {
      advice: "make git ignore the files it made in .gitignore",
      what: "it made files outside node_modules git doesn't ignore",
      paths: made.filter((path) => !NODE_MODULES.test(path))
    }
  ].filter(({ paths }) => paths.length > 0)
  return kinds.length === 0
    ? Option.none()
    : Option.some(
      `the install left the scratch clone dirty; ${kinds.map(({ advice }) => advice).join(", and ")}. ` +
        kinds.map(({ paths, what }) => `${what}: ${namesOf(paths)}`).join("; ")
    )
}

/**
 * fallow refuses a clone whose files differ from its commit, and its kills would be judged on what the install made of
 * them: an install that changes a tracked file (a lockfile pnpm rewrites, say) or leaves a file git doesn't ignore is
 * the end of the run. git's ignored files, node_modules among them, don't count.
 */
const checkInstalled = Effect.fnUntraced(function*(folder: string) {
  const dirty = dirtyInstall(yield* git(folder, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]))
  if (Option.isSome(dirty)) {
    return yield* new MutantsFailed({ message: dirty.value })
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

/** What makes a folder a workspace's root, for pnpm and for vite, whose root vitest keeps its module cache in. */
const WORKSPACE_ROOTS = [WORKSPACE, "lerna.json"]

const Workspaces = Schema.Struct({ workspaces: Schema.Unknown })
const hasWorkspaces = Schema.decodeUnknownOption(Schema.fromJsonString(Workspaces))

/**
 * The workspace root above folder, if there is one: a folder with a pnpm-workspace.yaml or lerna.json, or a
 * package.json with workspaces. A clone in it would be taken for one of its projects: vitest, fallow's included, puts
 * its module cache in the workspace root's node_modules.
 */
const enclosingWorkspace = Effect.fnUntraced(function*(folder: string) {
  const files = yield* Files
  for (let at = folder; ; at = dirname(at)) {
    const marked = yield* Effect.findFirst(WORKSPACE_ROOTS, (name) => files.exists(join(at, name)))
    const manifest = join(at, "package.json")
    const listed = (yield* files.isFile(manifest)) && Option.isSome(hasWorkspaces(yield* Effect.orElseSucceed(files.read(manifest), () => "")))
    if (Option.isSome(marked) || listed) {
      return Option.some(at)
    }
    if (dirname(at) === at) {
      return Option.none<string>()
    }
  }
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
  const temporary = yield* files.realPath(yield* folderForTests)
  const workspace = yield* enclosingWorkspace(temporary)
  if (Option.isSome(workspace)) {
    return yield* new MutantsFailed({
      message: `the temporary folder ${oneLine(temporary)} is inside the workspace at ${oneLine(workspace.value)}, which the scratch clone's ` +
        "install and tests would act on: set TMPDIR to a folder outside it"
    })
  }
  const folder = join(temporary, `standard-mutants-${name}`)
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
 * What a test can change in a clone that a reset doesn't put back: what git says of it (its refs, where HEAD is, its own
 * config) and the files of .git that git reads beside them (.git/info, where exclude makes git ignore files; .git/hooks;
 * .git/objects/info, where alternates point git at other object stores; .git/shallow), each by its hash; and what the
 * install made under node_modules, each entry by what lstat says of it. When git or the files couldn't be read, why not.
 */
interface GitState {
  readonly refs: ReadonlyMap<string, string>
  readonly head: string
  readonly config: ReadonlyMap<string, string>
  readonly files: ReadonlyMap<string, string>
  readonly installed: ReadonlyMap<string, string>
  readonly unreadable?: string
}

/** The folders and files of .git, beside refs, HEAD and config, that a test can change and git then reads. */
const GIT_FILES = [".git/info", ".git/hooks", ".git/objects/info", ".git/shallow"]

/** The files at path, relative to the clone, each by its hash: path itself if it is a file, those under it if a folder. */
const hashedAt = Effect.fnUntraced(function*(folder: string, path: string) {
  const files = yield* Files
  const at = join(folder, path)
  if (!(yield* files.exists(at))) {
    return []
  }
  const names = (yield* files.isFile(at)) ? [""] : yield* files.list(at)
  return yield* Effect.forEach(names, (name) => {
    const file = name === "" ? path : `${path}/${name}`
    return Effect.map(files.hash(join(folder, file)), (hash) => [file, hash] as const)
  })
})

/** The files of GIT_FILES, each by its hash. */
const gitFilesOf = (folder: string) =>
  Effect.map(Effect.forEach(GIT_FILES, (path) => hashedAt(folder, path)), (all) => new Map(all.flat()))

/**
 * What lstat says of an entry that a write to it changes: its type, size, modification time, inode and mode. A folder's
 * size and time change with the entries in it, which are compared themselves, so a folder's are left out.
 */
const entryOf = (info: FileSystem.File.Info): string =>
  info.type === "Directory"
    ? `${info.type} ${info.mode}`
    : [info.type, info.size, Option.match(info.mtime, { onNone: () => "", onSome: (date) => date.getTime() }), Option.getOrElse(info.ino, () => ""), info.mode]
      .join(" ")

/**
 * What the tools write under node_modules on every run, which isn't a test's doing: vitest's caches (its results under
 * .vite/vitest, the transformed modules under .vitest-cache, the bundled vitest.config.ts under .vite-temp) at the top
 * of a node_modules, and the file fallow's
 * launcher leaves in its platform package once it has checked the binary.
 */
const TOOLS_OWN = { top: new Set([".vite", ".vite-temp", ".vitest-cache"]), anywhere: new Set([".fallow-verified"]) }

const isToolsOwn = (name: string, top: boolean): boolean => TOOLS_OWN.anywhere.has(name) || (top && TOOLS_OWN.top.has(name))

/**
 * Every entry under the folder, relative to the clone, by what lstat says of it and, for a link, where it points, but
 * the tools' own (TOOLS_OWN; top says whether the folder is a node_modules itself). Links aren't followed: pnpm's
 * node_modules links each package into its own .pnpm folder, which is walked once.
 */
const treeAt = (
  fs: FileSystem.FileSystem,
  folder: string,
  path: string,
  top = true
): Effect.Effect<ReadonlyArray<readonly [string, string]>, PlatformError.PlatformError> =>
  Effect.gen(function*() {
    const entries = (yield* fs.readDirectoryEntries(join(folder, path))).filter(({ name }) => !isToolsOwn(name, top))
    const found = yield* Effect.forEach(entries, ({ name }) =>
      Effect.gen(function*() {
        const entry = `${path}/${name}`
        const info = yield* fs.lstat(join(folder, entry))
        const target = info.type === "SymbolicLink" ? ` → ${yield* fs.readLink(join(folder, entry))}` : ""
        const own = [entry, `${entryOf(info)}${target}`] as const
        return info.type === "Directory" ? [own, ...yield* treeAt(fs, folder, entry, false)] : [own]
      }), { concurrency: 16 })
    return found.flat()
  })

/** A folder that is a node_modules of the install's, as git lists it: "node_modules/", "packages/rules/node_modules/". */
const isModules = (path: string): boolean => /(?:^|\/)node_modules\/$/u.test(path)

/** What the install made under node_modules, entry by entry. */
const installedOf = Effect.fnUntraced(function*({ folder, installed }: Scratch) {
  const fs = yield* FileSystem.FileSystem
  const roots = installed.filter(isModules).map((path) => path.slice(0, -1))
  // One that is gone has no entries: a test that removes it shows as each entry removed.
  const trees = yield* Effect.forEach(roots, (root) =>
    Effect.flatMap(fs.exists(join(folder, root)), (present) => (present ? treeAt(fs, folder, root) : Effect.succeed([]))))
  return new Map(trees.flat())
})

const pairs = (text: string, separator: string): ReadonlyMap<string, string> =>
  new Map(text.split("\n").filter((line) => line !== "").map((line) => {
    const at = line.indexOf(separator)
    return at === -1 ? [line, ""] : [line.slice(0, at), line.slice(at + 1)]
  }))

const NONE: GitState = { refs: new Map(), head: "", config: new Map(), files: new Map(), installed: new Map() }

/** The clone's state now. */
export const gitState = (scratch: Scratch) =>
  Effect.gen(function*() {
    const { folder } = scratch
    const refs = pairs(yield* git(folder, ["for-each-ref", "--format=%(refname) %(objectname)"]), " ")
    const head = [
      (yield* git(folder, ["rev-parse", "HEAD"])).trim(),
      (yield* (yield* Process).run("git", [`--git-dir=${join(folder, ".git")}`, "symbolic-ref", "--quiet", "HEAD"], folder)).stdout.trim()
    ].join(" ").trim()
    const config = pairs(yield* git(folder, ["config", "--local", "--list"]), "=")
    const state: GitState = { refs, head, config, files: yield* gitFilesOf(folder), installed: yield* installedOf(scratch) }
    return state
  }).pipe(Effect.catch(({ message }) => Effect.succeed<GitState>({ ...NONE, unreadable: message })))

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

/** The most changed node_modules entries a warning names. */
const MOST_NAMED = 10

/** What the hooks note says, once, when a test changed .git/hooks. */
const HOOKS_NOTE = "mutants' own git commands run no hook (core.hooksPath=/dev/null), but a test's git commands in the clone do"

/** The warning for what the tests changed in git's own state, when they changed any. */
const gitWarning = (before: GitState, after: GitState): ReadonlyArray<string> => {
  const changes = [
    ...changesIn("ref", before.refs, after.refs),
    ...(before.head === after.head ? [] : ["HEAD moved"]),
    ...changesIn("config", before.config, after.config),
    ...changesIn("file", before.files, after.files)
  ]
  if (changes.length === 0) {
    return []
  }
  const hooks = changes.some((change) => change.startsWith("file .git/hooks/")) ? `; ${HOOKS_NOTE}` : ""
  return [`the tests changed git state in the scratch clone (${changes.join(", ")}): kills after it may be false${hooks}`]
}

/** The warning for what the tests changed of what the install made, when they changed any: MOST_NAMED of them named. */
const installedWarning = (before: GitState, after: GitState): ReadonlyArray<string> => {
  const changes = changesIn("", before.installed, after.installed).map((change) => change.trimStart())
  if (changes.length === 0) {
    return []
  }
  const more = changes.length - MOST_NAMED
  const named = `${changes.slice(0, MOST_NAMED).join(", ")}${more > 0 ? ` and ${more} more` : ""}`
  return [`the tests changed what the install made in the scratch clone (${named}): the runs after it, fallow's and the new tests', ran with the change`]
}

/**
 * What the tests changed in the clone, between before and after, as warnings: none when nothing did. A state that
 * couldn't be read is a change too.
 */
export const gitStateChanges = (before: GitState, after: GitState): ReadonlyArray<string> => {
  const unreadable = before.unreadable ?? after.unreadable
  if (unreadable !== undefined) {
    return [`the tests changed git state in the scratch clone (its git state couldn't be read: ${oneLine(unreadable)}): kills after it may be false`]
  }
  return [...gitWarning(before, after), ...installedWarning(before, after)]
}
