/**
 * The environment of what mutants starts. Every command it starts leaves out git's repository variables
 * (outsideTheRepository, through Process.layerWith), and NODE_PATH, which would let a command in the scratch clone load
 * packages from outside it. What runs the project's tests (fallow, the related run and each new-test run) also gets
 * FOR_TESTS. pnpm's install keeps pnpm's own git settings, since it may fetch a git dependency.
 */

/**
 * The variables git reads to find a repository, its work tree, index and objects, and the settings a parent git hands
 * on: what `git rev-parse --local-env-vars` lists (git 2.56). A git hook that runs mutants passes them on, and with them
 * a git command run in the clone, by mutants or by a test, would act on the project's repository instead.
 */
const REPOSITORY_VARIABLES = [
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_CONFIG",
  "GIT_CONFIG_COUNT",
  "GIT_CONFIG_PARAMETERS",
  "GIT_DIR",
  "GIT_GRAFT_FILE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_OBJECT_DIRECTORY",
  "GIT_PREFIX",
  "GIT_REPLACE_REF_BASE",
  "GIT_SHALLOW_FILE",
  "GIT_WORK_TREE"
]

/** The change to the environment of every command mutants starts (Process.layerWith). */
export const outsideTheRepository: Readonly<Record<string, undefined>> = Object.fromEntries(
  [...REPOSITORY_VARIABLES, "NODE_PATH"].map((name) => [name, undefined])
)

/**
 * What the project's tests get beside that, as env(1)'s arguments: git uses local repositories only, so nothing is
 * pushed or fetched over ssh or https, asks for no password, and reads no config of the user's or the system's; the
 * SSH agent and the programs that ask for a password are left out. The tests still have the network and the
 * environment's other tokens, and a test can still push to a path.
 */
const FOR_TESTS = [
  ...["SSH_AUTH_SOCK", "GIT_ASKPASS", "SSH_ASKPASS"].flatMap((name) => ["-u", name]),
  "GIT_ALLOW_PROTOCOL=file",
  "GIT_TERMINAL_PROMPT=0",
  "GIT_CONFIG_NOSYSTEM=1",
  "GIT_CONFIG_GLOBAL=/dev/null"
]

/** A command that runs the project's tests, as env(1) and its arguments, with temporary as its TMPDIR. */
export const forTests = (temporary: string, cmd: string, args: ReadonlyArray<string>): readonly [string, ReadonlyArray<string>] =>
  ["env", [...FOR_TESTS, `TMPDIR=${temporary}`, cmd, ...args]]
