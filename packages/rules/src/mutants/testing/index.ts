import { basename, join, relative } from "node:path"
import { NodeServices } from "@effect/platform-node"
import { Effect, Layer, Option, Ref } from "effect"
import type { Schema } from "effect"
import { Files, GitFailed } from "../../platform/index.ts"
import type { Git, Process, ProcessResult } from "../../platform/index.ts"
import { gitLayer, ProcessCalls, processLayer } from "../../platform/testing/index.ts"
import { ONE } from "./reports.ts"

export { ONE, TWO } from "./reports.ts"

/**
 * A project for mutants to run on without git, pnpm, systemd, fallow or vitest. Its clones are real folders, since the
 * clone's fallow is found on disk; what fallow and vitest say is up to the test.
 */

const ROOT = "/project"
/** Where pnpm says the project's store is. */
const STORE = "/store/v10"
export const HEAD = "1efa5b1".padEnd(40, "0")
export const BASE = "f2b5942".padEnd(40, "0")

/** File paths, relative to the git root, and what they hold. */
type Tree = Readonly<Record<string, string>>

/** A commit with a lockfile, a package.json and nothing else. */
export const LOCKED = { "pnpm-lock.yaml": "", "package.json": "{}" } satisfies Tree

/** One run of vitest. */
export interface VitestCall {
  /** The clone it runs in: "head" or "base". */
  readonly at: string
  /** What it is asked, with paths relative to the git root: ["related", "src/a.ts"] or ["run", "src/a.test.ts"]. */
  readonly asked: ReadonlyArray<string>
}

/**
 * What a run of vitest gives. A test's status is vitest's word for how it went, or "passed on a retry": a test whose own
 * retry option let it pass after a failed attempt, which vitest reports as "passed" with that attempt's error.
 */
export interface Answer {
  /** Each test file's tests, by title, and how each went. Without it, the run leaves no results. */
  readonly tests?: Readonly<Record<string, Readonly<Record<string, string>>>>
  /** The test files that don't load, and vitest's message for each. */
  readonly broken?: Tree
  /** The test files that fail outside their tests (an afterAll hook that throws), and vitest's message for each. */
  readonly failsOutside?: Tree
  readonly code?: number
  readonly stderr?: string
  /** Whether the tests are at the top of their file; they are in a describe named group otherwise. */
  readonly topLevel?: boolean
}

export interface Project {
  /** HEAD's files, with LOCKED's among them unless it has no lockfile. */
  readonly head: Tree
  /** The merge-base's files: LOCKED's when they aren't given. */
  readonly base?: Tree
  /** The changed files, and the hunk headers of each one's patch. */
  readonly changed: Tree
  readonly uncommitted?: ReadonlyArray<string>
  /** The refs the repository has that HEAD has a merge-base with: main, unless the test says otherwise. */
  readonly refs?: ReadonlyArray<string>
  /** How pnpm install ends in a clone. It succeeds when this isn't given. */
  readonly install?: (at: string) => ProcessResult
  /** What git status says in a clone after its install: nothing, unless this says otherwise. */
  readonly dirty?: string
  /** How fallow ends: ONE's report with exit 0 unless this says otherwise. It is given the patch of its --diff-file. */
  readonly fallow?: (args: ReadonlyArray<string>, patch: string) => ProcessResult
  /** Whether the install puts fallow in the clone; it does unless this is false. */
  readonly installsFallow?: boolean
  readonly vitest?: (call: VitestCall) => Answer
  /** What systemctl --user is-system-running says: no user systemd unless this is given. */
  readonly systemd?: ProcessResult
  /** How systemctl --user kill ends. */
  readonly kill?: ProcessResult
}

const OK: ProcessResult = { stdout: "", stderr: "", code: 0 }

/** fallow's report as it prints it, exit 0. */
export const reported = (report: Schema.Json, code = 0): ProcessResult => ({ stdout: JSON.stringify(report), stderr: "", code })

/** The clone a folder is: mutants names it standard-mutants-head or standard-mutants-base. */
const nameOf = (folder: string): string => basename(folder).replace("standard-mutants-", "")

const jsonOf = (folder: string, { broken = {}, failsOutside = {}, tests = {}, topLevel = false }: Answer): string =>
  JSON.stringify({
    testResults: [
      ...Object.entries(tests).map(([path, results]) => ({
        name: join(folder, path),
        message: failsOutside[path] ?? "",
        status: path in failsOutside || Object.values(results).includes("failed") ? "failed" : "passed",
        assertionResults: Object.entries(results).map(([title, status]) => ({
          ancestorTitles: topLevel ? [] : ["group"],
          title: title.replace(/ #\d+$/u, ""),
          status: status === "passed on a retry" ? "passed" : status,
          failureMessages: status === "failed" || status === "passed on a retry" ? ["AssertionError: expected false to be true"] : []
        }))
      })),
      ...Object.entries(broken).map(([path, message]) => ({ name: join(folder, path), message, status: "failed", assertionResults: [] }))
    ]
  })

/** The files of a clone's commit, which has a lockfile unless the test says otherwise. */
const treeOf = ({ base, head }: Project, folder: string): Tree => (nameOf(folder) === "head" ? head : base ?? LOCKED)

/** The value of a flag written --name=value. */
const flagOf = (args: ReadonlyArray<string>, name: string): string =>
  args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1) ?? ""

/** The command env(1) runs: what follows its own arguments (-u NAME, NAME=value). */
const commandOf = (args: ReadonlyArray<string>): ReadonlyArray<string> => {
  const at = args.findIndex((arg, index) => !arg.includes("=") && arg !== "-u" && args[index - 1] !== "-u")
  return args.slice(at)
}

/** What a call to vitest asks: its arguments but the flags, after "node <vitest's own script>". */
const askedOf = (command: ReadonlyArray<string>, folder: string): ReadonlyArray<string> =>
  command.slice(command.findIndex((arg) => arg.endsWith("/vitest.mjs")) + 1).flatMap((arg) => {
    if (arg.startsWith("-")) {
      return []
    }
    return [arg.startsWith("/") ? relative(folder, arg) : arg]
  })

/** git's subcommand among its arguments: the first that isn't an option or the value of a -c. */
const subcommandOf = (args: ReadonlyArray<string>): string =>
  args.find((arg, at) => !arg.startsWith("-") && args[at - 1] !== "-c") ?? ""

/** Whether the command runs fallow: node, then the clone's fallow bin. */
const isFallow = (command: ReadonlyArray<string>): boolean => command[1]?.endsWith("/bin/fallow") === true

const FALLOW_MANIFEST = JSON.stringify({ name: "fallow", version: "3.52.0", bin: { fallow: "bin/fallow" } })

const fakeProcess = Effect.fnUntraced(function*(project: Project) {
  const files = yield* Files
  const writeAll = (folder: string, tree: Tree) =>
    Effect.forEach(Object.entries(tree), ([path, text]) => files.write(join(folder, path), text), { discard: true })
  const vitest = (command: ReadonlyArray<string>, folder: string) =>
    Effect.gen(function*() {
      const answer = project.vitest?.({ at: nameOf(folder), asked: askedOf(command, folder) }) ?? {}
      if (answer.tests !== undefined || answer.broken !== undefined) {
        yield* files.write(flagOf(command, "--outputFile.json"), jsonOf(folder, answer))
      }
      return { stdout: "", stderr: answer.stderr ?? "", code: answer.code ?? 0 }
    })
  const git = (args: ReadonlyArray<string>, cwd: string): Effect.Effect<ProcessResult, never> => {
    const subcommand = subcommandOf(args)
    if (args.includes("--raw")) {
      const changes = Object.keys(project.changed).map((path) => `:100644 100644 1111111 2222222 M\0${path}\0`)
      return Effect.succeed({ ...OK, stdout: changes.join("") })
    }
    if (subcommand === "diff") {
      return Effect.succeed({ ...OK, stdout: project.changed[args.at(-1) ?? ""] ?? "" })
    }
    if (subcommand === "checkout" || subcommand === "read-tree") {
      return writeAll(cwd, treeOf(project, cwd)).pipe(Effect.orDie, Effect.as(OK))
    }
    if (subcommand === "status") {
      return Effect.succeed({ ...OK, stdout: project.dirty ?? "" })
    }
    if (subcommand === "ls-files") {
      // What git ignores right after the install.
      return Effect.succeed({ ...OK, stdout: "node_modules/\0" })
    }
    if (subcommand === "rev-parse") {
      return Effect.succeed({ ...OK, stdout: `${HEAD}\n` })
    }
    return Effect.succeed(OK)
  }
  const install = (cwd: string) =>
    Effect.gen(function*() {
      const ended = project.install?.(nameOf(cwd)) ?? OK
      if (ended.code === 0 && project.installsFallow !== false) {
        yield* files.write(join(cwd, "node_modules/fallow/package.json"), FALLOW_MANIFEST)
      }
      return ended
    }).pipe(Effect.orDie)
  const env = (args: ReadonlyArray<string>, cwd: string) => {
    const command = commandOf(args)
    if (!isFallow(command)) {
      return Effect.orDie(vitest(command, cwd))
    }
    const at = command.indexOf("--diff-file")
    const patch = at === -1 ? Effect.succeed("") : files.read(command[at + 1] ?? "")
    return patch.pipe(Effect.map((text) => project.fallow?.(command, text) ?? reported(ONE)), Effect.orDie)
  }
  /** Children's sh line (INTO_FILES): the command's output goes to the two files it names. */
  const intoFiles = (args: ReadonlyArray<string>, cwd: string): Effect.Effect<ProcessResult, never> => {
    const [out = "", err = "", inner = "", ...rest] = args.slice(3)
    return answer(inner, rest, cwd).pipe(
      Effect.tap(({ stderr, stdout }) => Effect.andThen(files.write(out, stdout), files.write(err, stderr))),
      Effect.map(({ code }) => ({ stdout: "", stderr: "", code })),
      Effect.orDie
    )
  }
  const answer = (cmd: string, args: ReadonlyArray<string>, cwd: string): Effect.Effect<ProcessResult, never> => {
    if (cmd === "sh") {
      return intoFiles(args, cwd)
    }
    if (cmd === "systemd-run") {
      const inner = args.slice(args.indexOf("--") + 1)
      return answer(inner[0] ?? "", inner.slice(1), cwd)
    }
    if (cmd === "systemctl") {
      return Effect.succeed(args.includes("is-system-running") ? project.systemd ?? { stdout: "offline\n", stderr: "", code: 1 } : project.kill ?? OK)
    }
    if (cmd === "pnpm") {
      return args[0] === "store" ? Effect.succeed({ ...OK, stdout: `${STORE}\n` }) : install(cwd)
    }
    return cmd === "git" ? git(args, cwd) : env(args, cwd)
  }
  return processLayer(({ args, cmd, cwd }) => answer(cmd, args, cwd))
})

const fakeGit = ({ base = LOCKED, head, refs = ["main"], uncommitted = [] }: Project): Layer.Layer<Git> =>
  gitLayer({
    locate: () => Effect.succeed({ toplevel: ROOT, gitDir: `${ROOT}/.git`, commonDir: `${ROOT}/.git`, prefix: "" }),
    head: () => Effect.succeed(Option.some(HEAD)),
    hasCommit: (_root, ref) => Effect.succeed(refs.includes(ref)),
    mergeBase: (_root, ref) =>
      refs.includes(ref) ? Effect.succeed(BASE) : Effect.fail(new GitFailed({ args: [], message: `fatal: Not a valid object name ${ref}` })),
    show: (_root, ref, path) => Effect.succeed(Option.fromUndefinedOr((ref === HEAD ? head : base)[path])),
    untracked: () => Effect.succeed(uncommitted)
  })

const onDisk = Files.layer.pipe(Layer.provide(NodeServices.layer))

/** The platform over the project, with the real Files, and Node's services for the command line. */
export const platformOf = (project: Project): Layer.Layer<Process | ProcessCalls | Files | Git | NodeServices.NodeServices> =>
  Layer.unwrap(fakeProcess(project)).pipe(
    Layer.provideMerge(Layer.mergeAll(onDisk, fakeGit(project), NodeServices.layer))
  )

/** A command as the tests see it: what sh (INTO_FILES), systemd-run and env(1) run, without their own arguments. */
const unwrapped = (cmd: string, args: ReadonlyArray<string>): readonly [string, ReadonlyArray<string>] => {
  if (cmd === "sh") {
    return unwrapped(args[5] ?? "", args.slice(6))
  }
  if (cmd === "systemd-run") {
    const inner = args.slice(args.indexOf("--") + 1)
    return unwrapped(inner[0] ?? "", inner.slice(1))
  }
  if (cmd === "env") {
    const command = commandOf(args)
    return [command[0] ?? "", command.slice(1)]
  }
  return [cmd, args]
}

/** A line for each command that makes a clone, installs it, or runs fallow or vitest in it; none for the rest. */
const described = (call: { readonly cmd: string; readonly args: ReadonlyArray<string>; readonly cwd: string }): ReadonlyArray<string> => {
  const [cmd, args] = unwrapped(call.cmd, call.args)
  if (cmd === "node") {
    return isFallow([cmd, ...args])
      ? [["fallow", `(${nameOf(call.cwd)})`, ...args.slice(1)].join(" ")]
      : [["vitest", `(${nameOf(call.cwd)})`, ...askedOf([cmd, ...args], call.cwd)].join(" ")]
  }
  if (cmd === "pnpm") {
    return args[0] === "install" ? [`pnpm install (${nameOf(call.cwd)})`] : []
  }
  return cmd === "git" && subcommandOf(args) === "clone" ? [`git clone (${nameOf(args.at(-1) ?? "")})`] : []
}

/** What has been run so far in the clones, and to make them: a line each, in order. */
export const commands = Effect.gen(function*() {
  const calls = yield* Ref.get(yield* ProcessCalls)
  return calls.flatMap(described)
})

/** Every call so far, as it was made: cmd and args. */
export const rawCalls = Effect.gen(function*() {
  const calls = yield* Ref.get(yield* ProcessCalls)
  return calls.map(({ args, cmd }) => [cmd, ...args])
})
