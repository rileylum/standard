# ADR: guards stop an agent from loosening the standard to get a green build

Status: accepted · Since: 0.3.0 · Worktrees: 0.3.1 · Stops that can't be checked: 0.3.2

## Context

`check` already refuses inline suppressions (no-suppressions ADR) and keeps the baseline from growing in CI
(baselines ADR). But a coding agent that wants a green build has other ways out, all inside its own session: edit
`tsconfig.json` or an oxlint config, add an edge to `standard.json`, raise a count in `.standard/baseline.json`,
change the failing test, or rewrite an accepted ADR. By the time CI sees it, the change is in a pull request that
looks green. Some of these can't be caught by CI at all: a looser config is just a config.

Agents run in more than one harness (Claude Code and Codex today, others later), each with its own hook payloads.
Hooks that only watch the edit tools miss a shell command that writes the same file. And a hook that blocks a
failing stop once and then lets the next one through gives up after one fix attempt, while one that never lets go
loops forever.

## Decision

- **One guard, in the package.** The guard is a second entry point of `@standard/rules`,
  `dist/guard/main.js`, written in TypeScript on the package's platform services. It is versioned and pinned with
  the rules, so a project's guard moves with its `check`. Hooks run it by path:
  `node node_modules/@standard/rules/dist/guard/main.js <claude|codex> <event>`.
- **One core, one adapter per harness, two checkpoints.** Each adapter turns its harness's hook payload into
  the same events (`session-start`, `pre-edit`, `post-edit`, `stop`) and renders the core's decision back. A new
  harness is one new adapter. The core checks an edit before it runs, and at Stop it compares every file git sees
  (plus ignored files under `.claude/` and `.codex/`, and ignored `.gitignore` and `.ignore` files, so an ignore
  file that hides itself is still seen), and git's index and HEAD, with a record taken at session start, so a
  change made any way is caught: a shell command, or a protected file staged or committed and then put back in the
  working tree. An edit the adapter can't read is refused: a Codex patch it can't parse, or a Claude Code edit tool
  whose input doesn't decode (MultiEdit, which the guard doesn't read, included).
- **A fixed policy.** Which paths are protected is fixed in the package, not configured per project (a
  policy file would have to protect itself):

  | Class | Paths | Who may edit |
  | --- | --- | --- |
  | Git | any `.git` folder or file, and a linked worktree's git folders | no one by hand: git commands |
  | Generated | `.standard/fallow*.json`, `pnpm-lock.yaml`, `dist/`, `*.tsbuildinfo`, `node_modules/`, `.copier-answers.yml` | no one by hand: the tool that writes it |
  | Baseline | `.standard/baseline.json` | no session: the person, with `check --save-baseline --rule <id> --adr <path>` |
  | Map | `standard.json` | narrowing the session start's map: anyone; widening: only when owned |
  | Config | `package.json`, `pnpm-workspace.yaml`, `tsconfig*.json`, `*.config.{ts,mts,cts,js,mjs,cjs}`, `.npmrc`, `.pnpmfile.cjs`, `.gitignore` and `.ignore` in any folder, and everything under `.github/` | only when owned |
  | Guard wiring | `.claude/`, `.codex/`, `AGENTS.md`, `CLAUDE.md` | only when owned |
  | Tests | `*.{test,spec}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}`, `__snapshots__/`, `testing/`, `fixtures/`, `test/` (each folder at any depth) | create (absent at the session's start): anyone; change or delete: only when owned |
  | ADRs | `docs/adr/` | create (absent at the session's start): anyone; change or delete: only when owned |
  | Everything else | the rest | with an Owns list: only when owned; without: anyone |

  Outside the project, an edit is blocked to the guard's own session record, and with an Owns list to the
  harnesses' own settings, where hooks are turned off: `settings*.json` in `~/.claude/` (or `CLAUDE_CONFIG_DIR`),
  and `config.toml`, `hooks.json` and `hooks/` in `~/.codex/` (or `CODEX_HOME`).

  Each block says what to do instead. With an Owns list it adds that an agent that really needs the edit should
  stop and write the stuck file, by its path; without one, a person is at the keyboard, and a Codex refusal tells
  them to make the change themselves or in Claude Code, which asks first. No message tells anyone to set
  `STANDARD_OWNS`: that is the driver's. A changed ADR is refused with "write a new ADR that supersedes it".
- **Owns comes from the caller, once.** A driver such as medrengard sets `STANDARD_OWNS` to a file of globs
  the session may change. The guard reads it once at session start, and the file itself can't be edited in the
  session, so a session can't widen its own Owns. With no `STANDARD_OWNS`, the session is a person's: "only when
  owned" becomes a question, which Claude Code asks and Codex (which can't ask) refuses. Claude Code refuses too in
  its bypassPermissions mode, which its hook payload names and in which nothing asks the person. `STANDARD_CHECK`,
  `STANDARD_STUCK` and `STANDARD_STOP_ROUNDS` set the check, the stuck file and the round count.
- **A record per session, kept where only its user can reach it.** The session-start hook records every file's
  hash, git's index and HEAD, which files had uncommitted changes, the map, the baseline and the stuck file, in a
  folder of the user's own, mode 0700: `$XDG_RUNTIME_DIR/standard-guard`, else `standard-guard-<uid>` in the
  temporary folder. The guard refuses a folder another user owns. The record is keyed by the session's id and pins
  the git root the session started in: every later hook judges paths, compares and runs the check there, whatever
  working folder its payload names, so moving into another repository (one made with `git init` inside the
  project, say) moves nothing. A hook that finds no record (the hooks were turned on mid-session, say) makes one
  then, at the root of the folder Claude Code started in (`CLAUDE_PROJECT_DIR`), else of its own working folder;
  that late start never counts as passed, so the first stop runs the check whatever changed, and a failing one says
  integrity wasn't recorded this session. (0.3.5) Under Codex the late start takes the root from the event's working
  folder only: `CLAUDE_PROJECT_DIR` is Claude Code's, and a Codex process that inherits one (started under Claude
  Code, say) would otherwise be judged against that folder's repository.
- **A worktree under the project is a copy of the project.** (0.3.1) A Claude Code subagent with
  `isolation: worktree` works in a linked git worktree under `.claude/worktrees/`, and its hooks carry the parent's
  session id, so they load the parent's record. A person or another tool can put a worktree anywhere in the project
  too. The guard asks git which linked worktrees of the root's repository lie under the root
  (`git worktree list`), and judges an edit inside one, the innermost, as if that worktree were the project: the
  same classes, by the path relative to the worktree, so the session's Owns globs mean the same files there as in
  the root (`apps/*/src/**` grants the worktree's `apps/*/src/`). Each Ask and Block names the copy:
  `.claude/worktrees/agent-x: tsconfig.json (Config)`. A worktree's start is recorded the first time an edit lands
  in it, in its own record beside the session's (`<session>.wt-<hash of its path>.json`), so subagents in different
  worktrees never overwrite each other's asks and approvals; a worktree removed and made again at the same path with
  another git folder gets a fresh record. Every file in a class the person approves, and the map, starts as the
  project had it when the session started (hashed the same way, a link by its target's text), not as the worktree
  holds it at its first edit, nor as its HEAD has it: the agent can make both, with a shell command, a commit in the
  worktree, or `git worktree add` at an older commit. A protected file in a worktree that differs from the project's
  start, is missing there, or isn't in the project's start is blocked as changed since the session started, as in
  the root, until it is put back as the project had it (a test or ADR the project's start lacks is new, and
  allowed). So an approval in a worktree approves exactly the diff the person is shown from the project's own
  content, and no shell change or commit can ride through it to the root. A worktree checked out at another state
  of a protected file than the project's start (another branch, say) blocks edits to that file until it matches.
  Not every folder git lists is a worktree: one git calls prunable is left out, and so is a folder that holds
  a path the project tracks. A shell can register any folder as a worktree (a worktree made elsewhere, its `.git`
  file moved in, `git worktree repair`), so such a folder stays the project's, for the guard and for `check`, which
  stops on it (exit 2) naming the folder and how to undo it.
  Independent nested repositories and submodules are not worktrees: they stay folders of the project, judged from
  the root, as before. A worktree's own `.git` file is Git, and its git folder lives in the root's, which is
  blocked already.
- **A worktree changes nothing the project's checks see.** (0.3.1) `check` leaves every worktree under the root
  out: of its file list (unmapped and unsupported files, package roots, the suppression scan, `--affected`), of
  oxlint (an `--ignore-pattern` per worktree) and of both fallow configs (`ignorePatterns`). Under `check --root`
  at a package folder, only the worktrees under that folder count. The template's root `vitest.config.ts` excludes
  them from the tests with `worktreeExcludes` from `@standard/rules/vitest/index.js`, which reads git's own worktree
  records with `node:fs` and counts a record only when the worktree's `.git` file points back to it (git's prunable
  rule). It can't read git's index, so a tracked folder registered as a worktree is left out of `pnpm test` too; the
  template's Stop runs `pnpm check` first, which stops on it. Its `.gitignore` ignores `.claude/worktrees/` so
  `git add -A` doesn't stage Claude's
  worktrees as embedded repositories. An ignore line alone isn't enough: oxlint, fallow, check's file list and
  vitest don't read it. Stop's snapshot of the root leaves worktrees out the same way, so the main session's Stop
  doesn't fail because a subagent made one. A worktree folder named with glob syntax (`*`, `\`, a leading `!`) is
  escaped, so its ignore pattern matches that folder only.
- **The project can't run code from a worktree.** (0.3.1) A worktree is a copy, and with Owns the guard lets a
  session write the copy's owned folders as it would the project's. Code the project imports from a worktree would
  run unlinted, outside the map, and written wherever Owns allowed. So when worktrees exist, `check` runs TypeScript
  once more (`tsc --listFilesOnly --explainFiles`, no type-check) and reports `standard:worktree-import` at each
  project file that brings in a file inside a worktree, by an import or a reference. TypeScript reads a folder
  whatever `.gitignore` says, so `.claude/worktrees/` is covered (fallow skips ignored folders and can't see such
  an import). The main session's Stop runs `check`, so it fails on it.
- **A worktree's work is judged when it reaches the project.** (0.3.1) There is no subagent Stop hook. A fresh
  worktree has no `node_modules`, so a check there would fail or need an install per subagent, and nothing in a
  worktree affects the project until git or a copy brings it in (a merge, a cherry-pick, a copy), where it lands in
  the root's files, index or HEAD and the main session's Stop judges it as any change. An approval follows its
  content back: Stop on the root accepts a protected file whose exact content (hash, and git blob for staged and
  committed copies) the person approved in any of the session's worktrees, by the path relative to its checkout.
  Approvals still count only with no Owns, and baseline growth fails as before.
- **Codex needs nothing new.** (0.3.1) `codex --worktree` runs the whole session in a worktree under
  `$CODEX_HOME/worktrees/`, outside the project, so the guard pins that worktree as the root, as it would any
  checkout: it needs `pnpm install` there, and hook trust carries over from the main checkout. Codex's subagents
  work in their parent's folder with its session id, so they are guarded as the parent is. Neither harness's
  adapter changed.
- **A Stop loop that gives up.** At Stop, if nothing changed since the session started or since the last
  pass (files, index and HEAD alike), the stop is let through with no check. Otherwise the guard checks integrity
  first: every changed path, and every staged or committed copy that changed, allowed by the policy; the map only
  narrowed unless owned; no baseline count above the session start's, in the working tree, the index or a new
  commit, Owns or not. Only when that holds does it run the check (`pnpm check && pnpm test` by default), so a
  changed script never runs before the Block. Each integrity failure says how to put the file back, offering
  `git checkout` only where that loses nothing of the person's, and the message adds that a change the person made
  is to be left and told to them. A failing stop, a check that can't start and a git or file error while comparing
  included, is sent back to the agent up to 3 times in a row ("round 1 of 3", then 2, then 3); the next failing
  stop after those writes `stuck.md` with the reason and lets the session end. Without Owns, the message tells the
  agent to say to the person what fails and what it needs. An agent that gives up by writing `stuck.md` itself is
  let through too, and so is every later failing stop of that session; a stuck file left from before the session
  doesn't count. Each stop let through with the work still failing shows the person a message saying so: the hook's
  `systemMessage`, which Claude Code shows, and Codex in its own view.
- **An exception names its ADR.** The one way to tolerate a finding is still a baseline entry, and since 0.3.0
  each baselined rule names the ADR that explains it (`adrs` in the baseline, written by `--adr`). A rule without
  one gets a `standard:baseline-unexplained` warning. A session never adds baseline entries: Stop fails any growth
  over the session start, so after a standard upgrade the person writes them, between sessions.
- **Approvals, not asks.** Without Owns, Claude Code's `post-edit` hook records the path, resulting hash and git
  blob of each edit the guard asked about: the edit ran, so the person approved it. At Stop, a changed protected
  file passes only if it still has that hash, and a staged or committed copy only if it is one of those blobs, so a
  denied ask followed by a shell edit, or a second edit after an approved one, fails. A protected file changed since
  the start any other way is refused at its next edit rather than asked about, so approving an edit can't approve
  that change too.
- **The template ships the hooks, failing closed.** A project made from the template commits
  `.claude/settings.json` and `.codex/hooks.json`. Every command wraps the guard so that any exit other than its own
  0 or 2 (no `node_modules`, a crash) blocks with "guard unavailable: run pnpm install"; Claude Code would
  otherwise treat those exits as allow. A bug inside the guard blocks with "guard failed: …", followed by what to
  do: fix a setting it names, else run `pnpm install` and try again, else tell the person; outside a git
  repository, run `git init`. Codex's commands find the guard through git, so outside a git repository they block
  before it runs, with "not a git repository: run git init (no commit needed)". `pnpm test:real` runs
  the rendered project's committed commands on recorded payloads, with no model.
  One exception, since 0.3.2: a stop that can't be checked is let through with a warning when the stop before it
  was blocked (at most one block). Both harnesses mark a stop that follows a blocked one with
  `stop_hook_active: true`, whichever hook blocked it. On such a stop, a failure the
  guard hits while handling it (outside a git repository in Claude Code, a git or file error, a defect) exits 0
  with a `systemMessage` to the person, "guard failed: … This stop was let through unchecked", and what to run.
  The template's Stop commands do the same when the guard can't run ("guard unavailable (exit N): this stop was let
  through unchecked") and, in Codex, outside a git repository; they keep the payload and read the flag with `grep`,
  so this needs neither node nor state. Without it the stop was blocked on every round, forever: once seen, 265
  rounds in ten minutes. A Stop payload the guard can't read still blocks every time, and edits and session starts
  still fail closed. The stop let through is written to the stuck file (or added to it, under "A stop the guard
  couldn't check"), so a driver that reads it sees the unchecked stop; the warning names the file, or says it
  couldn't be written, and the stop goes through either way. The file is where `STANDARD_STUCK` says (a blank value
  counts as unset), else `stuck.md` in the root: the guard takes the session record's root, or, when the record
  can't be read, `CLAUDE_PROJECT_DIR` (Claude only; since 0.3.5 the guard never reads it under Codex) or the event's
  folder and its git root; Claude's command takes `$CLAUDE_PROJECT_DIR`, and Codex's the git root, or its folder
  outside git. Neither writes through a symbolic link. A stuck file holding only these reports isn't the agent giving
  up: Stop records it as the start's, so the next failing stop is blocked at round 1 as usual. The cost: an agent
  that deliberately makes the guard fail after a blocked stop (corrupting its record, moving `node_modules`) gets
  the next stop through with a warning, two rounds sooner than the guard's own give-up. Deliberate tampering stays
  out of scope, as before. And the stop before may have been blocked for any reason (a failing check, the guard's
  own round, another hook), so a stop that can't be checked can go through with no block of its own.

## Consequences

- An agent can still fix code, add tests and add ADRs freely; what it can't do without an Owns list (or a person's
  yes) is change the gate itself.
- Baseline growth is caught locally, against the session start, with no git history needed. `check
  --fail-on-baseline-growth` stays the CI check, against the merge-base.
- A project that was already failing doesn't block a turn that changed nothing.
- Owns globs are matched with Node's `path.matchesGlob`: `*` stays inside one folder and `**` crosses folders
  (medrengard's old hooks let `*` cross `/`).

### Known limits

- The guard stops goal-seeking shortcuts. Deliberate tampering (config outside the root, code that rewrites files
  while the check runs, games with ignored files or git's internals) is out of scope, backed by review and by the
  person's sign-off before a change merges. A new way to tamper is not a guard bug, and isn't fixed as one. The
  session record, the guard's own code in `node_modules/@standard/rules/dist/`, `.git/info/exclude` and the
  harnesses' settings can all be rewritten through a shell command; that defeats the guard rather than loosening
  the standard.
- A folder that holds only files the project doesn't track (a new `lib/`, say) can be a git worktree: a plain
  `git worktree add lib` makes one, and a shell can register an existing folder by hand (a worktree made elsewhere,
  its `.git` file moved in, `git worktree repair`). The guard and `check` then take it for another checkout and
  leave it out, and the edit tools, not only a shell, may write there: under Owns, `lib/src/` is the copy's `src/`.
  New files there pass Stop and Owns, but the project can't use them: an import of one from the project's code is
  `standard:worktree-import`, and `check` fails. A folder registered by hand over new files still has them go into
  the project's commits (git lists them as the project's, and `git add -A` stages them), so they show in the
  change's diff for its reviewer. Registering a folder by hand is a game with git's internals, so tampering; a
  folder holding any tracked path isn't treated as a worktree, and `check` stops on it.
- Stop runs code the agent wrote outside any sandbox. The check runs in the hook's process, with the person's
  rights, not in the sandbox a harness may put the agent's own commands in, and the tests and source it runs are the
  agent's. Integrity comes first, so a changed config or `package.json` script doesn't run; the agent's code does.
- Stop compares before it runs the check, so the check itself can change files: a test that rewrites a protected
  file while the check runs isn't caught by that stop (it is tampering).
- The user's own pnpm config (`~/.npmrc`, `~/.config/pnpm/rc`) is outside the root: an edit to it is let through,
  Owns or not, and Stop never compares it, though it can change how the check runs (the shell its scripts run in,
  say). It is config outside the root, so tampering.
- Files git ignores are invisible to Stop, except under `.claude/` and `.codex/`, and ignore files themselves.
  Hiding a protected file that way takes an ignore file, which is protected config wherever it is and which Stop
  sees even when it ignores itself, or `.git/info/exclude`, which the edit tools can't reach (a shell command that
  does is tampering). An ignore file inside a folder an existing rule hides whole (`node_modules/`, `dist/`) isn't
  seen; it can only hide files there, which are hidden already.
- The guard can't tell the person's change from the agent's: a protected change the person makes during a session
  (an edit in their editor, `pnpm add`, `copier update`, a baseline save) fails the next stop like the agent's
  would. The stop's message tells the agent to leave such a change and tell the person; protected changes belong
  between sessions or through the prompt.
- `codex exec` prints no hook output, so a stop the guard lets through with the work still failing tells no one
  there; a driver reads `stuck.md`.
- The root is the one the session started in, whatever folder a later hook runs from. Only a linked worktree of
  the root's repository under the root is judged as a copy of the project. A worktree outside the project edited
  from a session rooted in it is outside the root, and let through as any path outside the root is. A shell edit
  inside an independent nested repository isn't seen by Stop, which lists only what the root's git sees.
- A worktree inside a folder the project's `tsconfig.json` includes is type-checked by `check` as the project's:
  `check` doesn't rewrite a project's tsconfig. In the template that rules out folders under `apps/` and
  `protocol/` (the include also takes `apps/*/*.config.ts`, so a worktree at `apps/wt` brings its
  `vitest.config.ts` in). `.claude/worktrees/` and other top-level folders are fine.
- A worktree removed and made again at the same path with the same git folder name keeps its old record, start and
  approvals; Stop doesn't look for remade worktrees. Claude Code names each subagent's worktree and git folder after
  its agent id, so this takes a person or tool reusing a name. A worktree record's approvals last for the session,
  even after the worktree is removed.
- A fresh worktree isn't runnable until `pnpm install` runs in it; the guard doesn't do that. Checked with 0.3.1:
  a `codex --worktree` checkout (`~/.codex/worktrees/<id>/<name>`) keeps the main checkout's hook trust. Before
  `pnpm install` there, the guard can't load, so every patch is blocked (guard unavailable); after it, a
  `package.json` patch is blocked as Config and Stop completes.
- A shell edit is caught at Stop, not when it happens.
- Stop hashes every file git sees and reads git's index and HEAD. That is small next to the check it gates, but it
  grows with the repo.
- A session whose start the guard didn't see is compared with the first hook's record, so a change made before
  then isn't caught by integrity. The check still runs, and a failing stop says the start wasn't recorded.
- The harnesses' settings are blocked only with Owns. Without, Claude Code asks before an edit to them itself,
  except in bypassPermissions mode, where nothing asks. The guard treats only bypassPermissions as a mode that
  can't ask: where something other than the person answers Claude Code's prompts (its auto mode, say), an approval
  the guard records may not be the person's.
- Two hooks of one session at once (parallel edits) each save the record, and the later save wins. What can be lost
  is an ask or an approval, which fails safe: Stop blocks the edit as unapproved.
- Codex runs a project's hooks only after the project and its hooks are trusted (`/hooks`); until then it runs
  unguarded.
- A Stop hook the harness kills at its timeout (900 s in the template) never reaches the wrapper, and the harness
  lets that stop through. A `STANDARD_CHECK` slower than that needs a larger timeout.
- Without Owns, Codex can't ask, so a person working in Codex makes protected changes themselves or in Claude Code.
