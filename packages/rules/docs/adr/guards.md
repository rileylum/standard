# ADR: guards stop an agent from loosening the standard to get a green build

Status: accepted · Since: 0.3.0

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
  (plus ignored files under `.claude/` and `.codex/`) with a snapshot taken at session start, so an edit made any
  way, a shell command included, is caught.
- **A fixed policy.** Which paths are protected is fixed in the package, not configured per project (a
  policy file would have to protect itself):

  | Class | Paths | Who may edit |
  | --- | --- | --- |
  | Generated | `.standard/fallow*.json`, `pnpm-lock.yaml`, `dist/`, `*.tsbuildinfo`, `node_modules/`, `.copier-answers.yml` | no one by hand: the tool that writes it |
  | Baseline | `.standard/baseline.json` | no one by hand: `check --save-baseline --rule <id> --adr <path>` |
  | Map | `standard.json` | narrowing: anyone; widening: only when owned |
  | Config | `package.json`, `pnpm-workspace.yaml`, `tsconfig*.json`, `*.config.*`, `.gitignore` | only when owned |
  | Guard wiring | `.claude/`, `.codex/`, `AGENTS.md`, `CLAUDE.md` | only when owned |
  | Tests | `*.test.ts`, `testing/`, `fixtures/`, `test/` | create: anyone; change or delete: only when owned |
  | ADRs | `docs/adr/` | create: anyone; change or delete: only when owned |
  | Everything else | the rest | with an Owns list: only when owned; without: anyone |

  Each block says what to do instead. With an Owns list it adds that an agent that really needs the edit should
  stop and write `stuck.md`; without one, a person is at the keyboard, and a Codex refusal tells them to make the
  change outside the session or set `STANDARD_OWNS`. A changed ADR is refused with "write a new ADR that supersedes
  it".
- **Owns comes from the caller, once.** A driver such as medrengard sets `STANDARD_OWNS` to a file of globs
  the session may change. The guard reads it once at session start, and the file itself can't be edited in the
  session, so a session can't widen its own Owns. With no `STANDARD_OWNS`, the session is a person's: "only when
  owned" becomes a question, which Claude Code asks and Codex (which can't ask) refuses. `STANDARD_CHECK`,
  `STANDARD_STUCK` and `STANDARD_STOP_ROUNDS` set the check, the stuck file and the round count.
- **A Stop loop that gives up.** At Stop, if nothing changed since the session started or since the last
  pass, the stop is let through with no check. Otherwise the guard checks integrity (every changed path allowed by
  the policy, the map only narrowed unless owned, no baseline count above the session start's) and runs the check
  (`pnpm check && pnpm test` by default). A failing stop is sent back to the agent up to 3 times in a row ("round 1
  of 3", then 2, then 3); the next failing stop after those writes `stuck.md` with the reason and lets the session
  end. Without Owns, the message tells the agent to say to the person what fails and what it needs. An agent that
  gives up by writing `stuck.md` itself is let through too.
- **An exception names its ADR.** The one way to tolerate a finding is still a baseline entry, and since 0.3.0
  each baselined rule names the ADR that explains it (`adrs` in the baseline, written by `--adr`). A rule without
  one gets a `standard:baseline-unexplained` warning. A session never adds baseline entries: Stop fails any growth
  over the session start, so after a standard upgrade the person writes them.
- **Approvals, not asks.** Without Owns, Claude Code's `post-edit` hook records each approved edit's
  path and resulting hash. At Stop, a changed protected file passes only if it still has that hash, so a denied ask
  followed by a shell edit, or a second edit after an approved one, fails.
- **The template ships the hooks, failing closed.** A project made from the template commits
  `.claude/settings.json` and `.codex/hooks.json`. Every command wraps the guard so that any exit other than its own
  0 or 2 (no `node_modules`, a crash) blocks with "guard unavailable: run pnpm install"; Claude Code would
  otherwise treat those exits as allow. A bug inside the guard blocks with "guard failed: …", followed by what to
  do: fix a setting it names, else run `pnpm install` and try again, else tell the person. `pnpm test:real` runs
  the rendered project's committed commands on recorded payloads, with no model.

## Consequences

- An agent can still fix code, add tests and add ADRs freely; what it can't do without an Owns list (or a person's
  yes) is change the gate itself.
- Baseline growth is caught locally, against the session start, with no git history needed. `check
  --fail-on-baseline-growth` stays the CI check, against the merge-base.
- A project that was already failing doesn't block a turn that changed nothing.
- Owns globs are matched with Node's `path.matchesGlob`: `*` stays inside one folder and `**` crosses folders
  (medrengard's old hooks let `*` cross `/`).

### Known limits

- Tampering is out of scope. The session state (under `$TMPDIR/standard-guard/`) and the guard's own code in
  `node_modules/@standard/rules/dist/` can be rewritten through a shell command. That defeats the guard rather than
  loosening the standard, and review remains the check for it.
- A shell edit is caught at Stop, not when it happens.
- Stop hashes every file git sees. That is small next to the check it gates, but it grows with the repo.
- Codex runs a project's hooks only after the project and its hooks are trusted (`/hooks`); until then it runs
  unguarded.
- A Stop hook the harness kills at its timeout (900 s in the template) never reaches the wrapper, and the harness
  lets that stop through. A `STANDARD_CHECK` slower than that needs a larger timeout.
- Without Owns, Codex can't ask, so a person working in Codex edits protected files outside it, or sets
  `STANDARD_OWNS`.
