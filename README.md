# standard

The architecture standard as a versioned package. `@standard/rules` (in `packages/rules/`) gives a project one
command, `check`. It runs four engines, prints every finding in one format, and applies one baseline:

| Engine | What it checks |
| --- | --- |
| `tsc` (TypeScript 7) | type errors, as `ts:type-error` |
| `effect-tsgo diagnostics` | Effect's diagnostics, as `effect:<rule>` |
| `oxlint` with this package's preset | size limits, the platform boundary, banned imports, anti-slop, Cloudflare's rules: `oxlint:<plugin>/<rule>` |
| `fallow` with config generated from `standard.json` | module boundaries, unused code, duplication, complexity: `fallow:<rule>` and `standard:*` |

`check` itself adds the map checks, dependency pins and the ban on inline suppressions (`standard:<rule>`).

TSX and JSX aren't supported yet: `check` reports each `.tsx` or `.jsx` file as `standard:unsupported-file`.

Every error says what's wrong, how to fix it, and where the rule's doc and ADR (architecture decision record: why
the rule exists) are. The docs ship inside the package, so they can be read offline. Warnings come after the errors,
one line per rule with its count and fix; `--warnings` lists each one in full, and `--format json` always has every
finding:

```
src/billing/index.ts:11:76  error  oxlint:eslint/no-restricted-properties
  'process.env' is restricted from being used.
  Fix: Read it through a platform/ service and inject it: process.env through the Config service (platform/config), Date.now through the Clock.
  See: node_modules/@standard/rules/docs/rules/oxlint/eslint/no-restricted-properties.md (ADR: node_modules/@standard/rules/docs/adr/platform-boundary.md)

Warnings, by rule (--warnings lists each one):
  1 warning  fallow:duplicate-export-alias  Fix: Keep one name for the binding and remove the other export names, after moving their importers to the kept name.

1 error, 1 warning
```

## Create a project

The repo is also a [Copier](https://copier.readthedocs.io/) template. It creates a project that passes `check` as
created: a pnpm workspace with `apps/server` (Node, Effect RPC over HTTP), `apps/ui` (Effect UI on Vite), a shared
`protocol/`, a `platform/` in each app, the context map in `standard.json`, one example feature (`hello`) end to end,
and an `AGENTS.md` for coding agents. It needs [uv](https://docs.astral.sh/uv/), Node 24 (24.22.1 or later) and pnpm 10.

```sh
uvx --from copier==9.19.1 copier copy https://github.com/rileylum/standard.git my-app
cd my-app && git init -b main && pnpm install
git add -A && git commit -m "copier copy"   # pnpm-lock.yaml included: commit it now and whenever it changes
pnpm check        # 0 errors (warnings: effect:unstableApiUsage only)
pnpm test
pnpm dev          # server on :3000, UI on Vite; the page shows the server's hello
pnpm build        # the UI, into apps/ui/dist
```

Copier asks for `project_name` (a lowercase slug, which names the `@<name>/*` packages) and `standard_source` (where
`@standard/rules` is installed from; the default is this repo). The project pins `@standard/rules` at the release tag
it was made from, so the template and the rules share one version. To move a project to a newer release, run
`uvx --from copier==9.19.1 copier update` in it, then `pnpm install` and `pnpm check`.

The template's root `vitest.config.ts` leaves git worktrees inside the project out of `pnpm test` (with
`worktreeExcludes` from `@standard/rules/vitest/index.js`), and its `.gitignore` ignores `.claude/worktrees/`, where
Claude Code puts its subagents' worktrees (see [Guards](#guards)). A project made before 0.3.1 gets both by updating
`@standard/rules` and copying the template's `vitest.config.ts` and that `.gitignore` line.

Copy from a release tag only: the default (the latest tag) or `-r v<version>`. From any other ref (`-r HEAD`, or a
source with commits past its last tag) Copier renders the pin as a `git describe` string such as
`#v0.2.0-1-g958bfc9`, which pnpm can't resolve.

## Install

The package isn't on a registry. Install a release tag as a git dependency, pinned to the tag, with pnpm:

```json
{
  "devDependencies": {
    "@standard/rules": "git+https://github.com/<owner>/standard.git#v0.2.0&path:packages/rules",
    "@types/node": "24.19.4",
    "typescript": "7.0.2"
  },
  "dependencies": {
    "effect": "4.2.0"
  }
}
```

- The `#v0.2.0` tag is the pin. Pin `@standard/rules` to a release tag, not a commit: the baseline growth check
  reads the standard's version from the tag. `check` reports any git dependency whose ref isn't a `v<semver>` tag or
  a full 40-character commit sha, and a commit pin or a `file:`/`link:` path for `@standard/rules`
  (`standard:unpinned-dependency`). pnpm overrides (`pnpm.overrides`, `resolutions`, and `overrides` in
  `pnpm-workspace.yaml`) are held to the same rules, and the growth check reads the standard's version from an
  override that replaces it. `check` reads `pnpm-workspace.yaml` with the `yaml` package (stricter than pnpm's
  parser), and reports a file it can't read as `standard:unreadable-workspace`.
- pnpm builds the package on install (its `prepare` script compiles `dist/`). pnpm 10 runs a git dependency's
  build scripts only when you allow them, so add the package to `onlyBuiltDependencies` in your
  `pnpm-workspace.yaml` (create the file if you don't have one) before `pnpm install`. Without it, the install stops
  with `ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED`.

  ```yaml
  onlyBuiltDependencies:
    - "@standard/rules"
  ```
- The engines (oxlint, fallow, @effect/tsgo, oxlint-tsgolint) come with the package, at the exact versions its
  fixtures were tested with. You don't install or pick them.
- TypeScript is the exception. effect-tsgo finds it in your project, so you declare `typescript` at exactly the version
  the package pins, 7.0.2 for v0.2.0 (`standard:typescript-version`). `effect` is your own dependency, at an exact
  4.x version (`standard:effect-version`).

Extend the package's TypeScript config, which turns on strict mode and the Effect diagnostics. `check` type-checks
with your `tsconfig.json`, so it also checks that config (`standard:tsconfig-drift`): it must extend the base,
directly or through another config, keep the base's strict flags and its `@effect/language-service` plugin entry,
and not set `noCheck` or `generateTrace`. Use one `tsconfig.json` that includes your sources, tests included: a
module file it leaves out is `standard:untyped-file`, and a solution-style config (`references` and no files of its
own) isn't supported yet, so `check` stops on it.

```json
{
  "extends": "@standard/rules/tsconfig/base.json",
  "compilerOptions": { "noEmit": true, "types": ["node"] },
  "include": ["src"]
}
```

`"types": ["node"]` needs `@types/node` in your devDependencies, as in the install example above; without it tsc
stops with TS2688. Drop both if your code doesn't use Node's APIs.

Add `check`'s generated files to `.gitignore` by name, not the whole `.standard/` folder: commit
`.standard/baseline.json`, and a committed file that an ignore rule matches is `standard:ignored-file`.

```
.standard/fallow.json
.standard/fallow-edges.json
```

## Write standard.json

`standard.json`, at the project root beside `package.json`, is the context map. It lists every module and the modules
each one may import:

```json
{
  "$schema": "./node_modules/@standard/rules/schema/standard.schema.json",
  "modules": {
    "billing": { "path": "src/billing", "mayUse": ["ledger", "platform"] },
    "ledger": { "path": "src/ledger", "mayUse": ["platform"] },
    "platform": { "path": "src/platform", "mayUse": [] }
  }
}
```

- **path** is a folder relative to the root, with no globs, `./` or trailing `/`, or a single file
  (`src/main.ts`) for a module that is one file. Paths can't nest.
- **mayUse** lists the modules this one may import. Other modules reach a folder module only through its `index.ts`,
  and its tests may use its own `testing/` folder, plus the `index.ts` and `testing/` of each module in `mayUse`.
- **mayUse** reaches a module only through its `index.ts` (or `index.js`, for a JavaScript module).
- **entries** (optional) lists the files that a tool loads by path, such as a lint plugin, inside the module's
  folder: one existing file each, with no globs (`check` stops with exit 2 on a glob or a missing file). They count
  as entry points, so they aren't reported as unused, but they are not public: another module that needs something
  from one imports it through that module's index. Adding an entry widens the map, like adding an edge.
- **vendored** (optional) lists folders inside the module that hold code copied from upstream as it is. TypeScript
  may leave them out (`standard:untyped-file` skips them); every other rule still applies, and their findings are
  baselined. Marking a folder vendored narrows the check, so record why in an ADR, as
  `docs/adr/vendored-code.md` does for the package's own copy of anti-slop.

**Entry points.** fallow decides what code is live by walking imports from the entry points: your `package.json`'s
`main`, `bin` and `exports`, plus every test file (`*.test.*` or `*.spec.*`, Vitest's default names), every
single-file module (`src/main.ts`) and each module's `entries`. A project with none of `main`, `bin` or `exports` has no entry point but its tests, so `check` reports its
live code as `fallow:unused-file`. Declare where your code starts in `package.json`, or as `entries`.

Each module's `testing/` folder holds its test layers and fakes. `check` regenerates fallow's config from this map on
every run. Every way the map and the tree can disagree is a finding:

| Drift | Rule |
| --- | --- |
| a file in no module (a tool config at the root, such as `vitest.config.ts`, is exempt, and so is one at the root of each pnpm workspace package, such as `apps/ui/vite.config.ts`) | `standard:unmapped-file` |
| a module whose folder is gone | `standard:missing-module` |
| an allowed edge no import uses | `standard:unused-dependency` |
| an import the map doesn't allow | `standard:forbidden-dependency` |
| modules that may use each other, directly or through others | `standard:module-cycle` |

Removing a module or an edge only makes the map stricter, and any change may do it. Adding one widens the map:
make it a change of its own, so it gets reviewed as one.
`docs/adr/context-map.md` in the package has the reasoning.

## Run check

```sh
pnpm exec check                    # the whole project
pnpm exec check --affected         # lint and analyse only what this branch changed (types stay whole-project)
pnpm exec check --complexity       # also list every function's complexity, worst first, as advice
```

| Flag | Meaning |
| --- | --- |
| `--root <dir>` | the project to check (default `.`) |
| `--format human\|json` | `human`: one block per error, then the warnings as one line per rule with its count and fix; `json`: `{ "findings": [...], "slack": [...] }` with every finding and the baseline's slack, and with `--complexity` also `"complexity": [...]` and `"unmatched": {...}`, which is `null` beside `"oxlintUnavailable": "<reason>"` when oxlint's numbers can't be read, or only `"complexityUnavailable": "<reason>"` when there is no list (default `human`) |
| `--warnings` | with human output: list each warning in full, as errors are |
| `--affected` | oxlint gets only the files changed since the merge-base with `--base`, plus untracked files, and fallow gets `--changed-since` (the whole project when `standard.json` or a `package.json` changed, or a file was deleted). tsc, effect-tsgo, unused edges, pins and suppressions always cover the whole project. |
| `--complexity` | also list every function's complexity (cognitive, cyclomatic, NPath, nesting, lines, and how many files import its file), worst first: the 10 worst in human output, all of them under `complexity` in JSON; with `--affected`, only those in the changed files. Advice: never a finding, never baselined, and it never changes the exit code: if the list or oxlint's part of it can't be read, stderr says why and the findings decide as usual (`docs/complexity.md` in the package explains the fields). |
| `--base <ref>` | the branch `--affected` and the growth check measure from (default `main`) |
| `--save-baseline` | write `.standard/baseline.json` from this run's baselinable findings, and say on stderr what it allows. Refused with `--affected`. Nothing is written when the run stops (exit 2). |
| `--rule <id>` | with `--save-baseline`: replace only this rule's counts. Refused (exit 2) for an id no rule has, or a rule that can't be baselined, and without `--adr`. |
| `--adr <path>` | with `--save-baseline --rule <id>`: the ADR that says why the rule is tolerated, a file inside the project. Recorded in the baseline; refused (exit 2) when the file doesn't exist. |
| `--fail-on-baseline-growth`, `--no-fail-on-baseline-growth` | compare the baseline with the base ref's. On by default when `CI` is set. |

Exit codes: `0` when no error is left after the baseline (warnings alone pass), `1` when at least one is, and `2` when
`check` couldn't give a verdict: a rule with no catalog entry, an engine that failed, a missing or invalid
`standard.json`, `package.json` or `tsconfig.json` (with tsc's own error), or not being in a git repository. `check` needs a git repository in every mode,
because it lists the project's files through git: in a new project, run `git init` and commit the files first.

### Baselines

`.standard/baseline.json` counts known findings per rule and file, so a project can adopt the standard, or a new rule,
without fixing everything first. A run subtracts the counts. If a file has more findings for a rule than its count,
all of them are reported. If it has fewer, the count has slack: after the summary, `check` prints one note per
(rule, file) pair, such as `baseline allows 2 effect:globalErrorInEffectFailure in src/billing/legacy.ts, found 1 —
run check --save-baseline to tighten it` (`--format json` lists them under `slack`). Slack isn't an error and doesn't
change the exit code, but until the baseline is saved again it lets that many new findings in unseen. For a rule that
isn't in the installed version of the standard, the note says what to do instead: if a newer standard saved the
baseline, run `pnpm install`; otherwise delete the rule's `counts` and `adrs` entries from the file, and its ADR file if
nothing else cites it. `--affected` doesn't report slack, since it doesn't look at every file. In CI the growth check
fails if any count rises. A rule's count may grow only in the change that upgrades the standard past that rule's
`since`. The package's changelog (`node_modules/@standard/rules/CHANGELOG.md`) gives the command for each new rule.

TypeScript errors, Effect errors and `standard:*` findings can't be baselined. Inline suppression comments
(`oxlint-disable`, `@ts-expect-error`, `fallow-ignore`, `@effect-diagnostics` and the rest) are findings
themselves (`standard:inline-suppression`). Baseline the finding instead and record why in an ADR.

### Baseline exceptions

A baselined finding is an exception, and every exception says why. Write an ADR in the project
(`docs/adr/<name>.md`: what the findings are, why they stay, when they go), then baseline the rule with it:

```sh
pnpm exec check --save-baseline --rule <id> --adr docs/adr/<name>.md
```

The baseline records the link per rule, next to the counts:

```json
{ "version": 1,
  "counts": { "oxlint:eslint/max-lines": { "src/legacy/big.ts": 1 } },
  "adrs":   { "oxlint:eslint/max-lines": "docs/adr/legacy-big-files.md" } }
```

One ADR explains why a rule is tolerated, and the counts say exactly where. A rule with counts but no ADR, or one
whose ADR is gone, gets a `standard:baseline-unexplained` warning, whose fix is the command above.
`check` refuses that command for a rule that isn't in the installed version of the standard. The warning for such a rule
gives the same fix as its slack note, above.
`--save-baseline` without `--rule` (adopting a whole project) keeps the ADRs of the rules that remain.
This repo's own baseline links each rule to `docs/adr/vendored-code.md`.

### In CI

With `CI` set, `check` also runs the growth check, which compares `.standard/baseline.json` with the one at the
merge-base of `HEAD` and `--base` (default `main`). So does `--affected`, for its changed files. A CI checkout of a
pull request often has `origin/main` but no local `main`; `check` then measures from `origin/main` by itself. When git
still can't find the merge-base (a shallow checkout, or a base branch with another name), `check` stops with exit 2
and says so. Fix it in one of these ways:

- name the base branch as the checkout has it (`git branch -a` lists them): `--base origin/main`;
- check out with full history: `actions/checkout` with `fetch-depth: 0`, or `git fetch --unshallow origin main`;
- turn the growth check off for that run: `--no-fail-on-baseline-growth` (only where another job runs it).

## Run mutants

```sh
pnpm exec mutants --vitest-project unit                  # which changes to this branch's code the unit tests don't notice, since its merge-base with main
pnpm exec mutants --vitest-project unit --format json    # every mutant, the tests the branch adds, and the warnings
```

`mutants` runs `fallow mutation` on the lines the branch changed, in a scratch clone of `HEAD`, and lists the mutants
the tests don't kill, with those no test runs and those fallow pruned counted apart. It also runs each test the branch
adds 10 times and says whether fallow named it as a killer. It takes minutes and it is advice: it exits 0 with the
report whatever the report says (2 when it can't make one, or when fallow couldn't run), and neither the guard's check
at Stop nor CI runs it. In this repo, `pnpm mutants` runs the first line. With several vitest projects, name one:
fallow's setup of all of them at once can outlast its watchdog.

The tests run with your rights, your network and the tokens in your environment: a mutant that turns off a check in
the code they run can make that code publish, delete or send what it otherwise wouldn't. They run in a scratch clone
with no remote, which keeps them away from your repository's git state, not from the rest of your machine.
`docs/mutants.md` in the package has the report, its statuses and JSON, and what the isolation does and doesn't stop.

## Guards

A project made from the template ships hooks for Claude Code (`.claude/settings.json`) and Codex
(`.codex/hooks.json`) that run the package's guard, so a coding agent can't make the build green by loosening the
standard. The guard runs at four points: when a session starts (it records every file), before each file edit (it
blocks or asks), after each edit (Claude Code only: it records what the person approved) and when the agent stops
(it checks the whole change). Its messages say what to do instead.

The words it uses:

- An ADR (architecture decision record) is a short file in `docs/adr/` that records one decision and why.
- The map is `standard.json`: the modules, and which modules each one may import (`mayUse`). Narrowing the map
  removes a module or an allowed import; widening it adds one.
- The Owns file is a list of globs, one per line, naming the files a session may change. A tool that runs sessions
  for you (a driver, such as medrengard, which runs one session per planned step) passes its path in
  `STANDARD_OWNS`. A file the list matches is owned. With no Owns file, the session is a person's, at the keyboard.

What's protected:

- never edited by hand: generated files (`pnpm-lock.yaml`, `.copier-answers.yml`, `dist/`, `*.tsbuildinfo`,
  `node_modules/`, `.standard/fallow*.json`), the baseline, `.standard/baseline.json`, and git's own files (`.git/`).
  The message names the command that changes each one.
- only when owned: config (`package.json`, `pnpm-workspace.yaml`, `tsconfig*.json`,
  `*.config.{ts,mts,cts,js,mjs,cjs}`, pnpm's `.npmrc` and `.pnpmfile.cjs`, `.gitignore` and `.ignore` in any
  folder, and everything under `.github/`), the guard's wiring (`.claude/`, `.codex/`, `AGENTS.md`, `CLAUDE.md`),
  and changes to existing tests (snapshots in `__snapshots__/`, and the helpers in `test/`, `testing/` and `fixtures/`
  folders, included) and ADRs (new ones are always fine; to change a decision, write a new ADR that supersedes the old
  one).
- the map: narrowing it, from what it was when the session started, is always fine; widening it only when owned.
- in a session with an Owns file, never: the harnesses' own settings, where hooks are turned off
  (`~/.claude/settings*.json`, and `config.toml` and the hooks in `~/.codex/`).

In a person's session, Claude Code asks before a protected edit, and the edit goes ahead only if the person
approves it. Codex can't ask, so it refuses: the person makes the change themselves, or makes it in Claude Code and
approves it there. Claude Code bypassing permissions can't ask either, so it refuses too: run it without, and
approve the prompt. A protected file that changed since the session started without the person's approval (by a
shell command, say) is refused, not asked about, since approving the edit would approve that change too: put the
file back first.

When the agent stops, the guard compares every file git sees, and git's index and new commits, with the session's
start, so a change made any way (a shell command, or a copy staged or committed and then put back in the working
tree) is caught. It always judges the project the session started in, wherever the agent's commands have moved
since. The stop fails on a protected change that wasn't owned or approved, a widened map, or a baseline count that
grew (in the file, a staged copy or a new commit), and says how to put each file back. Once none of those is left,
if anything changed, the guard runs the check: never before, so a changed script in `package.json` can't run
first. A failing stop is sent back to the agent to fix, up to 3 times in a row ("round 1 of 3", then 2, then 3). The
next failing stop after those ends the turn, and `stuck.md` (git-ignored) says what still fails. The agent can end
the turn sooner by writing `stuck.md` itself; one left from an earlier session doesn't count. Each turn that ends
with the work still failing shows the person a message saying so. If the guard didn't see the session start (its
hooks were turned on mid-session, say), the first stop runs the check whatever changed, and a failing one says the
start wasn't recorded.

A git worktree of the project inside its folder (a Claude Code subagent's under `.claude/worktrees/`, or one a
person or another tool made) is a copy of the project. An edit inside it gets the same decision the same file would
get in the project, by its path inside the worktree, so an Owns glob such as `apps/*/src/**` grants the worktree's
`apps/*/src/` too, and every ask or block names the copy (`.claude/worktrees/agent-x: tsconfig.json (Config)`).
A worktree's protected files start as the project had them when the session started, not as the worktree or its
commits have them: one that differs there (a shell change before the first edit, a commit in the worktree, a
worktree made at an older commit) is blocked as changed since the session started, as in the project, until it is
put back. A folder holding files the project tracks is never a worktree, whatever git says, and `check` stops on one
registered as such. Worktrees change nothing the checks see: `check` leaves them out, the template's root
`vitest.config.ts` leaves them out of the tests, and Stop ignores them. The project's code can't use them either: an
import from the project into a worktree is `standard:worktree-import`, which fails `check` and so Stop. Their work is judged when it reaches the project (a merge, a cherry-pick, a
copy), by the same Stop as any change; an edit the person approved in a worktree stays approved when the same
content comes back. Keep worktrees out of folders `tsconfig.json` includes (in the template, `apps/` and
`protocol/`): `check` type-checks those. A Codex session started with `--worktree` runs in a worktree outside the
project and is guarded there like any project once it has `pnpm install` and its hooks are trusted.

So a session can't add baseline entries: `pnpm exec check --save-baseline` is an ordinary command (see
[Baseline exceptions](#baseline-exceptions)), but a stop fails if any count grew during the session. After a
standard upgrade adds findings you accept, run it yourself, between sessions, with an ADR saying why they stay. The
guard can't tell the person's change from the agent's, so a protected change made by hand during a session (a
baseline save, `copier update`, an edit in an editor) fails the next stop too, and the stop's message tells the
agent: if the person made this change, leave it and tell them; protected changes belong between sessions or through
the prompt.

Every hook command wraps the guard so that if it can't run (no `node_modules`, a crash) every edit is blocked with
"guard unavailable: run pnpm install". A stop that can't be checked is let through with a warning that it wasn't
checked when the stop before it was blocked (at most one block). The guard runs only in a git repository: outside
one, every edit is blocked too, and a stop is let through on the same terms, so run `git init` (no commit needed).
The same goes for a stop the guard fails on. Each stop let through this way is also written to the stuck file, so a
driver sees it; the guard doesn't take that report for the agent giving up. Codex runs a project's hooks only once
you trust them, one time per project: trust the project when Codex offers, then open `/hooks` in Codex, review the
guard's three Codex hooks (session start, before an edit, stop; Codex has no after-edit hook) and trust them. Until
then Codex runs unguarded.

A driver passes the rest through the environment:

| Env | Meaning | Default |
| --- | --- | --- |
| `STANDARD_OWNS` | absolute path to the Owns file: globs relative to the git root, one per line (`#` comments). Read once at session start; the file itself can't be edited in the session. `*` stays inside one folder, `**` crosses folders. | unset: a person's session, which asks |
| `STANDARD_CHECK` | the shell command whose exit 0 means done | `pnpm check && pnpm test` |
| `STANDARD_STUCK` | where the stuck file goes | `<root>/stuck.md` |
| `STANDARD_STOP_ROUNDS` | failing stops in a row sent back to the agent before the guard gives up | `3` |

A driver sets them in Claude Code in a `--settings` file's `env`, and in Codex on the `codex` process. The guard
keeps each session's record in a folder of the user's own, mode 0700: `$XDG_RUNTIME_DIR/standard-guard`, else
`standard-guard-<uid>` in the temporary folder (`TMPDIR`); it refuses a folder another user owns. A repo without the
package installed can run the guard by path, where `<standard>` is a clone of this repo, built with `pnpm install`
and `pnpm -C packages/rules build`: `node <standard>/packages/rules/dist/guard/main.js <claude|codex>
<session-start|pre-edit|post-edit|stop>`, with the hook payload on stdin. The reasoning, and what the guard doesn't
stop, are in `docs/adr/guards.md` in the package.

## This repo

```sh
pnpm install
pnpm test          # unit tests, against recorded tool output
pnpm test:real     # the real engines on fixture copies, check end to end, and the template rendered and run
pnpm check         # check on packages/rules itself
```

`pnpm test:real` renders `template/` with Copier from a tagged temp clone and installs the project for real, so it
needs [uv](https://docs.astral.sh/uv/) (`uvx`) and network access.

GitHub Actions runs `pnpm check`, `pnpm test` and `pnpm test:real` on every pull request and every push to `main`
(`.github/workflows/ci.yml`). A project made from the template gets its own CI; see its README.

`fixtures/clean` passes every rule. Each `fixtures/violations/<rule>/` gives exactly that one rule.

To release, bump `packages/rules/package.json`'s version and add a `## <version>` entry to
`packages/rules/CHANGELOG.md` (it ships with the package) that lists
every rule whose doc says `since: <version>`, each with its baseline command or fix steps. Then, on a clean tree:

```sh
pnpm release <version>     # runs packages/rules/scripts/release.ts
```

If an engine's version changed since the previous tag, set `since: <version>` on each rule the bump makes stricter,
or add a line `no-stricter: <package>` to the entry (see the CHANGELOG's preamble).

The script refuses on a dirty tree, an existing tag, a version mismatch, an incomplete changelog entry, or an
engine bump with neither a rule whose `since` moved nor a `no-stricter` line. Then it
runs `pnpm test`, `pnpm test:real` and `pnpm check`, and prints the `git tag` command. It doesn't tag or push.
Run it on a quiet machine: `pnpm test:real` includes the `speed` project, whose CPU budgets can fail when other work
loads the machine.
