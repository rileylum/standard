# mutants

`mutants` changes the code a branch changed, a little at a time, and reports which of those changes the branch's tests
don't notice. Each change is a mutant: `===` becomes `!==`, a `+` becomes a `-`, a condition becomes `true`. A mutant
that no test fails on is a gap in the tests, or code that does nothing. The mutants come from `fallow mutation`
(fallow 3.52.0, which this package already pins); `mutants` runs it in a scratch clone, maps its report, and adds
evidence about the tests the branch adds.

The tests run with your rights, your network and the tokens in your environment: a mutant that turns off a check in the
code they run can make that code publish, delete or send what it otherwise wouldn't. They run in a scratch clone with
no remote, which keeps them away from your repository's git state, not from the rest of your machine
([Isolation](#isolation) says what it does and doesn't stop).

```sh
pnpm exec mutants                       # the branch's changes since its merge-base with main
pnpm exec mutants --vitest-project unit # with several vitest projects: the tests of one
pnpm exec mutants --base v1.2.0         # since a tag or a commit
pnpm exec mutants --format json         # every mutant, the new tests and the warnings
```

## It is advice

`mutants` takes minutes, so run it by hand, before review. Neither the guard's check at Stop nor CI runs it. It exits 0
with the report whatever the report says, and 2 when it can't make a report or when fallow couldn't run, in which case
the report is still printed and says why (see [Exit codes](#exit-codes)). A surviving mutant is a question, not a verdict: some are equivalent (the change can't be
seen from outside), and some point at code that no test should need. A mutant that no test runs (`no coverage`) is a
line the tests never reach.

## Flags

| Flag | Meaning |
| --- | --- |
| `--base <ref>` | what the branch is compared with: its changes count from the merge-base of `HEAD` and this branch, tag or commit (default `main`, or `origin/main` when there is no local `main`) |
| `--vitest-project <name>` | the one vitest project whose tests run: fallow's `--runner-project` and vitest's `--project`. Default: every project, for fallow (as its committed config selects them) and for the related and new-test runs, which is fine for a project with one vitest project. With several, name one: fallow's setup of all of them at once can outlast its watchdog, and the error then says to pass `--vitest-project`. One run covers one project; there is no merging of several |
| `--max <n>` | the most mutants that a test covers to run, in fallow's rank order; `0` runs all (default `60`) |
| `--format human\|json` | `human`: what wasn't killed, a line each; `json`: the whole report (default `human`) |

The project's committed fallow config stays in force: which files fallow mutates, its limit per line, its per-mutant
time cap (`mutation.mutantTimeCap`) and any minimum score. Its `mutation.runnerProjects` and
`mutation.runnerConfig`, which choose the vitest projects or config that fallow's own runs use, limit fallow only:
`mutants` doesn't read them, and its related and new-test runs use every vitest project. To run the same tests
everywhere, name the project with `--vitest-project`. Only committed changes are mutated: the clone is of `HEAD`, and
uncommitted changes are listed as not mutated.

## The report

```text
mutants, 99ddca1 → 7c2e4f0: 60 of 1473 run (fallow 3.52.0, project unit)
  killed 56 · survived 4 · timeout 0 · error 0 · no coverage 41 · pruned 14
  not run: 1358 left out (--max 60, or the committed per-line limit)
survived  src/billing/total.ts:44:9  condition  === → !==
no coverage  src/billing/refund.ts  no test in project unit runs these lines  (6 mutants)
new tests: 32 · never named as a killer 3 (sample: 60 of 1473) · failed in some of 10 runs 0
note: the tests changed git state in the scratch clone (a tag): kills after it may be false
survived: every test that runs the mutant's line passed with the mutant in it.
```

The first line gives the merge-base, `HEAD`, how many mutants ran of those fallow made, and the fallow version and
the vitest project that ran (`every vitest project` without `--vitest-project`). When fallow didn't run it says
`nothing for fallow to run` (the branch changed no code, or `HEAD` is the merge-base, and the exit is 0) or
`fallow didn't run` (it couldn't start, a warning says why, and the exit is 2). The second line counts each status. A
third, only when some mutants are pending, says how many were left out by `--max` or the committed per-line limit and
how many fallow's time cap stopped. Then come the mutants that ran and weren't killed (survivors first, then
timeouts and errors), one line per file whose changed lines no test runs, the new tests, the files fallow skipped, and
the warnings, each as a `note:`. With no changed source lines it says `no changed source lines to mutate`; with changed
lines that gave no mutant, `the changed source lines gave no mutants` (not when fallow didn't run: nothing was tried).
With `--vitest-project`, a line no test runs says `no test in project <name> runs these lines`: the tests of another
project may run it.

### Statuses

| Status | fallow's status | Meaning |
| --- | --- | --- |
| `killed` | `killed` | a test failed with the mutant in |
| `survived` | `survived` | every test that runs the mutant's line passed with it in |
| `timeout` | `timeout` | the tests didn't finish in time with the mutant in, as with a loop that no longer ends |
| `error` | `runtime_error`, `compile_error`, `flaky`, `equivalent`, `not_killed_by_target`, and any status fallow adds later | something other than a test's verdict decided the mutant. The reason gives fallow's status and its message, or `fallow status <name>` for one this version of `mutants` doesn't know |
| `noCoverage` | `no_coverage` | no test runs the line, so no test ran (`"no test runs this line"`, or with `--vitest-project`, `"no test in project <name> runs this line"`) |
| `pruned` | `pruned` | fallow didn't run it, and says why: `pruned: dead-code`, `pruned: side-effect-sink` and so on |

`noCoverage` and `pruned` are counted apart from each other and from `survived`: they are fallow's reach, mutants it
didn't run tests on. A mutant fallow left pending isn't listed and has no status; it counts in `sampled.mutants`, and in
one of two places beside it. `sampled.notRun` has those fallow's time limits stopped: its per-mutant cap
(`mutation.mutantTimeCap` in the committed fallow config), or a run's time budget running out before it got to them
(fallow's `--time-budget` flag, which `mutants` doesn't pass; fallow's config has no such key); one warning then gives
both counts. `sampled.leftOut` has those left out by a limit: past `--max`, or past the committed per-line limit. fallow
gives no reason for a mutant past `--max` or one a time budget never reached, so `mutants` tells them apart by why
fallow says the run is partial.

### JSON

`--format json` prints one object, `schemaVersion: 1`:

| Field | Meaning |
| --- | --- |
| `base`, `head` | the merge-base of `HEAD` and `--base`, and `HEAD`, as full SHAs |
| `engine` | `{ "name": "fallow", "version": "3.52.0" }`; `version` is `null` when fallow didn't run (with nothing to mutate, or when it couldn't start: then a warning says why, and the exit is 2) |
| `sampled` | `mutants`: every mutant fallow made (none in tests or the files that serve them: see [What it can't find](#what-it-cant-find)), pending ones included; `run`: those it ran (neither pending, `noCoverage` nor `pruned`); `notRun`: the pending ones fallow's time cap or time budget stopped; `leftOut`: the pending ones past `--max` or the committed per-line limit; `max`: `--max` (`0`: no limit). Each mutant is in one place: `mutants` is the length of `mutants[]`, plus `notRun`, plus `leftOut` |
| `summary` | how many listed mutants have each status, under `killed`, `survived`, `timeout`, `error`, `noCoverage` and `pruned` |
| `mutants[]` | one per mutant: `id` (fallow's `mutant_id`), `file` (relative to the git root), `line` and `column` (where it starts, from 1), `operator`, `edit`, `status`, `statusReason` (`null` for `killed`, `survived` and `timeout`), `killedBy` (fallow's id of the first test that failed with it, absent when none) and `durationMs` (how long its tests took, in fallow's words; `null` when no test ran it: `noCoverage` and `pruned` mutants) |
| `newTests[]` | the tests the branch adds: `id`, `file`, `runs`, `failures`, `incomplete` and `namedAsKiller` (see [New tests](#new-tests)) |
| `newTestsUnavailable` | present only when the new-test check couldn't run at all, with the reason: no lockfile at the merge-base, an install that failed there, or fallow didn't run (`"fallow didn't run"`; the exit is 2 then) |
| `newTestsUnavailableFiles[]` | `{ file, at, reason }`: a test file whose tests couldn't be listed or trusted, at `"head"` or at the merge-base (`"base"`); its tests are left out. A file is left out when it doesn't load, a test of it fails, or it fails outside its tests (an `afterAll` that throws: `fails outside its tests: …`), there or in any of its 10 runs; and when, in any of its 10 runs, vitest fails with every test of the file passed (an unhandled error or rejection: `vitest failed with every test of the file passed in n of 10 runs: …`). A file that fails at the merge-base is left out entirely, since all its tests would otherwise look new |
| `notRun` | `uncommitted`: changed files not mutated because the changes aren't committed; `skipped[]`: `{ file, reason }` for each file fallow didn't mutate, in fallow's words |
| `warnings[]` | what makes the evidence less sure: git state the tests changed, files they changed, what they changed under `node_modules`, a test that fails without any mutant, the mutants dropped from tests and the files that serve them, fallow's own errors (`fallow: <code>: <message>`), the time cap, a vitest run stopped at mutants' 10-minute cap, a related run that failed outside any test file, a scope that couldn't be killed |

`edit` is fallow's description of the change, `from → to`, which may be a placeholder such as `<condition>`: it is
fallow's text, not the source text. `killedBy` keeps fallow's form, `<file>::<titles joined by " > ">`, with
`<project>::` in front when fallow runs several vitest projects and ` (2)` after the second test of one name in one
file.

## New tests

fallow says which mutants the tests kill, but nothing about the tests a branch adds. `mutants` finds them: it lists the
tests in the changed test files, and in the test files that `vitest related` finds for the changed source files (a
change that only deletes lines counts, since removing a filter can add tests), at
`HEAD` and at the merge-base, and a test is new when its id is only at `HEAD`. It runs each test file that holds a new
test 10 times, with retries off, and gives each new test:

- `runs`: in how many of the 10 runs it ran (a run that skips it doesn't count), and `incomplete`: how many of the
  runs gave no result for its file;
- `failures`: in how many it failed. A new test that fails in some runs and passes in others is flaky;
- `namedAsKiller`: whether fallow named it as the test that killed some mutant. fallow makes no mutant in a test
  helper, so a test whose only kills would be there is never named.

fallow names only the first test that fails for each mutant, so `namedAsKiller: false` means fallow never named the test,
not that the test can't fail; the human line says "never named as a killer". When some mutants didn't run (`--max`, or
the time cap), a good test can go unnamed, so the human line gives the sample and no names; the JSON has every test.
When there are no mutants at all (a branch that only adds tests), the human line says `no mutants to kill` and names no
test.

## Exit codes

- `0`: the report is printed, whatever it says. fallow's own score gate (a minimum score in the committed fallow config)
  can fail; the human report says so once, and the exit is still 0.
- `2`: `mutants` couldn't make a report, or fallow couldn't run. Without a report, one line on stderr says why: `--base` isn't a ref, the scratch clone or its install
  failed (an install that needs a newer lockfile, or one that changes `pnpm-lock.yaml`, says `update and commit
  pnpm-lock.yaml`; one that changes other tracked files says to commit them as the install leaves them or stop its
  scripts changing them; one that makes files under a `node_modules` that git doesn't ignore says to add `node_modules`
  to `.gitignore`, and one that makes other such files says to make git ignore them; each kind's advice comes first,
  then up to five of each kind's paths and how many more), the temporary folder is inside a workspace (`set TMPDIR to a folder outside
  it`), fallow exited 2 (an unknown `--vitest-project`, its setup watchdog, which with several vitest projects and none
  named says to pass `--vitest-project`) or printed something that isn't a report, or a systemd user scope couldn't be
  started. When fallow couldn't start at all (the clone has no
  fallow, say), the report is printed all the same, with `engine.version` `null` and the reason in its warnings and on
  stderr: a consumer that reads exit 2 as "no report" should still try stdout.
- `130`, `143`, `129`, `131`: stopped by SIGINT, SIGTERM, SIGHUP or SIGQUIT, after the same cleanup.

## Isolation

The tests can do anything you can do, so `mutants` keeps them away from your repository, not from your machine. What
it guards against is what a mutant makes the tests do by accident to your repository, your pnpm store and your
processes: a check turned off, a path or a branch name changed. It doesn't defend against a test written to escape:
the tests are your project's own code, and they run with your rights.

What it does:

- It clones `HEAD` into a temporary folder (`git clone --no-hardlinks`), removes the clone's remote, gives it hooks of
  its own (an empty folder, so your global hooks don't run in it) and no reflog, and installs it with
  `pnpm install --offline --frozen-lockfile --package-import-method=copy` from your pnpm store: the packages are copies,
  so a test that writes into a dependency in the clone doesn't change the store, or the projects linked to it. A
  commit without a `pnpm-workspace.yaml` of its own is installed with `--ignore-workspace`, and a temporary folder
  inside another workspace (a `pnpm-workspace.yaml`, `lerna.json` or `package.json` with `workspaces` above it) is an
  exit 2: pnpm would install that workspace, and vitest would keep its cache there. fallow, the related run and the
  new-test runs all run in the clone; your checkout isn't touched. A second clone, of the merge-base, lists the tests
  there.
- What it starts doesn't see git's repository variables (`GIT_DIR`, `GIT_WORK_TREE` and the rest, which a git hook
  would pass on), pnpm's `NPM_CONFIG_WORKSPACE_DIR` (either spelling, which would send the clone's install into your
  checkout) or `NODE_PATH`. The tests also get `GIT_ALLOW_PROTOCOL=file`, `GIT_TERMINAL_PROMPT=0`,
  `GIT_CONFIG_NOSYSTEM=1` and `GIT_CONFIG_GLOBAL=/dev/null`, and no `SSH_AUTH_SOCK`, `GIT_ASKPASS`, `SSH_ASKPASS`,
  `DBUS_SESSION_BUS_ADDRESS` or `XDG_RUNTIME_DIR`: git in a test uses local repositories only, asks for no password and
  reads none of your git config, and a plain `systemd-run --user` in a test fails.
- Before fallow, before each run that lists the tests, and before each new-test file's 10 runs, it puts the clone's
  work tree back as its commit has it, and removes every file a test left there, even one git ignores (`git clean -x`),
  keeping what the install made (`node_modules`) as it is.
- It reads the clone's refs, `HEAD`, local config and the files under `.git/info` (where an `exclude` can make git
  ignore a file), `.git/hooks`, `.git/objects/info` (where `alternates` can point git at another object store) and
  `.git/shallow` before any test runs and after the last. A change is a warning,
  `the tests changed git state in the scratch clone (…): kills after it may be false`: fallow runs every mutant in the
  same clone, so the state can't be put back between mutants. A hook a test writes doesn't run for `mutants`' own git
  commands, but does for a test's. Files the tests change in the work tree, as fallow reports them, are a warning too.
- It compares every entry under the install's `node_modules` (its type, size, time, inode and mode) at the same two
  points, but for what vitest and fallow write there on every run: vitest's `.vite`, `.vite-temp` and `.vitest-cache` at the
  top of a `node_modules`, and anything named `.fallow-verified` at any depth (fallow's launcher leaves one in its
  platform package). A change is a warning, `the tests changed what the install made in the scratch clone (…)`: it
  isn't put back, so fallow's later mutants and the new-test runs ran with it.
- With a user systemd (`systemctl --user` answers), each command it starts runs in a systemd user scope of its own,
  `standard-mutants-<run>-<n>.scope`, which is killed as soon as the command is done and when `mutants` stops. So a
  process a test starts, even one in a session of its own (`setsid`), doesn't outlive the run, unless it leaves the
  scope (below). A command counts as done when it exits: the command's own output goes to files, so a process it
  started that still holds that output open doesn't keep `mutants` waiting. That is the command's output only: a
  process that a test starts and leaves holding its vitest worker's output keeps that vitest run going until
  `mutants`' cap of 10 minutes on one vitest run, which then stops it and says so in a warning.
- The install in the clone is stopped after 30 minutes, and fallow after 4 hours (a smaller `--max` ends it sooner);
  either is an exit 2.
- It removes its clones and temporary folders at the end, and names on stderr any it couldn't remove.

What it doesn't stop:

- The tests have your network, your files outside the clone, and every token in your environment besides those above.
  A test can push to a repository by its path, your own included: the clone has no remote, not no way out.
- A process a test asks your service manager to start (`systemd-run --user`, or anything else over D-Bus) runs
  outside the scope, so the scope's kill doesn't end it. The tests' environment has no session bus, but a test that
  finds the bus by itself (`/run/user/<uid>/bus`) can still ask.
- A process can move itself out of the scope into another cgroup you own, by writing its pid to that cgroup's
  `cgroup.procs`; the scope's kill doesn't end it then. Only a test written to escape does that.
- A test that writes into `node_modules` changes the runs after it: `mutants` warns, and doesn't undo it. A write
  into the caches it doesn't compare (`.vite`, `.vite-temp` and `.vitest-cache` at the top of a `node_modules`, and
  anything named `.fallow-verified`, folder and contents, at any depth) isn't warned.
- Without a user systemd (a container, macOS, some CI), a process a test starts can outlive the run when it is in a
  session or process group of its own (`setsid`). What is left in a command's own process group is stopped with it,
  whether the command ended by itself or was interrupted: SIGTERM, then SIGKILL 5 seconds later.
- pnpm's install records each clone it installs under your store's `projects/` folder. The links point at the removed
  clones afterwards; `pnpm store prune` clears them. Nothing else in the store changes: fallow writes nothing there.

## What it can't find

fallow doesn't mutate test files (`*.test.ts`), and `mutants` gives fallow (as `--diff-file`) only the changed lines
of the files that aren't tests and don't serve them, by path, whatever the extension: not those of `*.test.*` and
`*.spec.*` files, declaration files (`*.d.ts`) or files under a `test/`, `tests/`, `testing/`, `fixtures/`, `dist/` or
`node_modules/` folder, such as a module's test helpers in `testing/`. So fallow makes no mutant there, and none takes
a place of `--max`. Should fallow report one anyway, it is left out of `mutants[]` and every count, and one warning
gives how many and names up to five of their files. Every other file fallow mutates stays, `.vue`, `.svelte` and `.astro` files included; but `mutants`
starts fallow only when the branch changes a JavaScript or TypeScript file (or a test), so a branch that changes only
such files says `no changed source lines to mutate`. So `mutants` finds gaps in the code a branch changes, not in a test harness. The template's `protocol/src/wire.test.ts` is such a harness. The three gaps found in it so far are caught by
its own calibration rows and by the standard's tests that render and run the template; `mutants` reports none of them,
in the standard's repository or in a project made from the template.

Mutants come from the lines the branch changed, so code that the branch didn't change but now depends on isn't
mutated. And a run of one vitest project says nothing about the tests of the others: run it once per project.
