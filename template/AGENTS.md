# Agent guide

This project follows the architecture standard: `@standard/rules` checks it, and its template made it.

## Before you write code

Read Effect's own guide, `node_modules/effect/AGENTS.md`, in full, from top to bottom, before you write or change
any code. Don't search it for the API you need: read all of it first, then come back to it for detail. It's
inside `protocol/` or either app (`effect` is each package's dependency, so the project root has no copy). It is
the guide for the exact `effect` version this project pins, so prefer it to anything you remember or find online.
The `ai-docs/` folder beside it has worked examples, including the UI (`effect/ui`).

## The lockfile

After the first `pnpm install`, commit `pnpm-lock.yaml`, and commit it again whenever it changes. It pins the exact
`@standard/rules` commit and every package this project installs, so a moved tag or a new package release can't
change what runs here.

## Before you finish

Run `pnpm check` and fix every error it reports. Each error says what's wrong, how to fix it, and which doc
explains the rule. Then run `pnpm test`. Don't add inline suppressions (`oxlint-disable`, `@ts-expect-error`,
`fallow-ignore`, …): `check` reports them as errors of their own.

`check` also prints `effect:unstableApiUsage` warnings. A warning that names a module listed in
`docs/adr/effect-unstable-apis.md` is expected: this project uses those unstable APIs on purpose. Leave it. A warning
that names any other unstable module is a decision: either add the module to that ADR, or use a stable API instead.

Run `pnpm check --complexity --affected` to see how complex the functions you changed are, as advice on where to
simplify, not as numbers to chase (`node_modules/@standard/rules/docs/complexity.md`).

## Guards

`.claude/settings.json` and `.codex/hooks.json` run `@standard/rules`' guard, so a session can't make the build green
by loosening the standard. The guard runs at four points: when a session starts (it records every file), before each
file edit (it blocks or asks), after each edit (Claude Code only: it records what you approved) and when the agent
stops (it checks the whole change). The why is in `node_modules/@standard/rules/docs/adr/guards.md`.

The words it uses:

- An ADR (architecture decision record) is a short file in `docs/adr/` that records one decision and why.
- The map is `standard.json`: the modules, and which modules each one may import (`mayUse`). Narrowing the map
  removes a module or an allowed import; widening it adds one.
- The Owns file is a list of globs, one per line, naming the files a session may change. A tool that runs sessions
  for you (a driver, such as medrengard) passes its path in `STANDARD_OWNS`. A file the list matches is owned. With
  no Owns file, the session is a person's, at the keyboard.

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

What happens:

- In a person's session, Claude Code asks you before a protected edit, and the edit goes ahead only if you approve
  it. Codex can't ask, so it refuses: make the change yourself, or make it in Claude Code and approve it there.
  Claude Code bypassing permissions can't ask either, so it refuses too: run it without, and approve the prompt.
- A protected file that changed since the session started without your approval (by a shell command, say) is
  refused, not asked about, since approving the edit would approve that change too: put the file back first.
- When the agent stops, the guard compares every file git sees, and git's index and new commits, with the
  session's start, so a change made any way (a shell command, or a copy staged or committed and then put back in
  the working tree) is caught. It always judges the project the session started in, wherever the agent's commands
  have moved since. The stop fails on a protected change that wasn't owned or approved, a widened map, or a
  baseline count that grew (in the file, a staged copy or a new commit). Once none of those is left, if anything
  changed, the guard runs the check, `pnpm check && pnpm test`: never before, so a changed script in `package.json`
  can't run first.
- A failing stop is sent back to the agent to fix, up to 3 times in a row ("round 1 of 3", then 2, then 3). The
  next failing stop after those ends the turn, and `stuck.md` (git-ignored) says what still fails. The agent can
  end the turn sooner by writing `stuck.md` itself; one left from an earlier session doesn't count. Each turn that
  ends with the work still failing shows you a message saying so.
- If the guard didn't see the session start (its hooks were turned on mid-session, say), the first stop runs the
  check whatever changed, and a failing one says the start wasn't recorded.
- A driver sets `STANDARD_OWNS` to its Owns file, `STANDARD_CHECK` to the check command, `STANDARD_STUCK` to where
  the stuck file goes and `STANDARD_STOP_ROUNDS` to the number of rounds (3 by default).
- Codex runs a project's hooks only once you trust them, one time per project: trust the project when Codex offers,
  then open `/hooks` in Codex, review the guard's three Codex hooks (session start, before an edit, stop; Codex has
  no after-edit hook) and trust them. Until then Codex runs unguarded.
- If the guard can't run (no `node_modules`, say), every edit is blocked with "guard unavailable": run
  `pnpm install`. A stop that can't be checked is let through with a warning that it wasn't checked when the stop
  before it was blocked (at most one block). The guard runs only in a git repository: outside one, every edit is
  blocked too, and a stop is let through on the same terms, so run `git init` (no commit needed). A stop let through
  unchecked is also written to the stuck file.
- `pnpm exec check --save-baseline --rule <id> --adr docs/adr/<name>.md` is an ordinary command, but a stop fails if
  any baseline count grew during the session, so a session can't add baseline entries. After a standard upgrade adds
  findings you accept, run it yourself, between sessions, with an ADR saying why they stay.
- The guard can't tell your change from the agent's, so a protected change you make during a session (a baseline
  save, `copier update`, an edit in your editor) fails the next stop too. If the person made this change, leave it
  and tell them; protected changes belong between sessions or through the prompt.

## The rules

- The module map is `standard.json`. Every source file belongs to one module, and a module imports only the modules
  in its `mayUse`, through their `index.ts`. A new folder needs a module; a new import across modules needs an edge.
  Adding a module or an edge widens the map: make the change in `standard.json` with the feature that needs it, and
  call it out, because map changes are reviewed in the diff.
- The rule docs, and the ADRs behind them, are in `node_modules/@standard/rules/docs/`. Every error `check` prints
  names its doc.
- The two apps share nothing but `protocol/`: the server never imports the UI, and the UI never imports the server.
- `platform/` in each app holds the app's adapters to the outside world: its config (`process.env`), and its network
  clients and servers. Features get those through services that `platform/` provides, never directly.
  A test that opens a socket skips when `CODEX_SANDBOX_NETWORK_DISABLED` is `1` (Codex's sandbox, which denies
  every socket, loopback included) and runs everywhere else, as in `apps/ui/src/platform/platform.test.ts`.
  `apps/server/src/main.ts` and `apps/ui/src/shell/` are the composition roots: they wire the runtime (Node, the
  page's `document`) and the layers together, and hold no feature logic.

## The example module: hello

`hello` is one feature end to end. Copy its shape for a new feature:

- `protocol/src/index.ts` declares the `Hello` RPC (Schema only), and `protocol/src/hello.test.ts` round-trips it.
- `protocol/src/wire.test.ts` round-trips every Schema `protocol/src/index.ts` exports, RPC payloads, successes and
  errors included, and each RPC's whole response (its exit: success, errors, middleware errors and defects), under the
  RPC's parse options, through the JSON wire. Each error an RPC's response can carry also has a test of its own, sent in
  that response: `<rpc>.exit.error`, `<rpc>.exit.streamError` and `<rpc>.exit.middleware.<key>`. One that is a union has
  a test for each member instead, such as `<rpc>.exit.error[0] (NotFound)`, unless its `mode` is `"oneOf"`. An RPC that
  sets `Rpc.ParseOptions` also has tests of its payload and its stream's chunks under them. A new Schema or RPC needs
  nothing added to it.
  When a test says that one value `came back as` another, that other value is what the receiver gets. In an `.exit`
  test, that is usually because the RPC's errors and its middleware's are one union there, and one was taken for
  another: give each error its own `_tag`. When a test `under its parse options` fails with a `SchemaError`, the RPC's
  own client or server refuses what one sends the other, so the call can't work. With `onExcessProperty: "error"`, say,
  the Schema sends a field that it doesn't declare. Fix the Schemas, not the test.
- `apps/server/src/hello/` handles it (`HelloLive`), tested through its `index.ts`.
- `apps/ui/src/hello/` calls it through `HelloClient` in `apps/ui/src/platform/` and renders the greeting with
  the kit in `apps/ui/src/shared/ui/`. Its test uses `HelloClientTest` from `apps/ui/src/platform/testing/`.
- `apps/server/src/main.ts` and `apps/ui/src/shell/main.ts` wire it in.

A new feature `<name>` gets the folders `apps/server/src/<name>/` and `apps/ui/src/<name>/`, its RPCs in
`protocol/src/`, and the modules `server/<name>` and `ui/<name>` in `standard.json` (with the edges they need). Then
wire it in:

- Server, in `apps/server/src/main.ts`: serve one group made of every feature's RPCs, and provide every feature's
  handlers: `RpcServer.layer(HelloRpcs.merge(<Name>Rpcs))` with `Layer.provide([HelloLive, <Name>Live])`.
  `RpcServer.layer` takes one group, so a second `RpcServer.layer` for the new group isn't the way.
- UI, in `apps/ui/src/shell/`: `BrowserHost.mount` puts one component on `#app`, so don't mount a second one there.
  Either add a parent component in `ui/shell` that declares `Hello(h, {})` and `<Name>(h, {})` in its view and mount
  that, or add a second element to `index.html` and mount the new feature on it. The feature's client goes in
  `apps/ui/src/platform/` next to `HelloClient`, with the same two layers: `layerAt(url)`, which
  `platform.test.ts` uses to call a test server, and `layer`, which is `layerAt("/rpc")`. `main.ts` provides
  `layer` too: `Layer.provide([HelloClient.layer, <Name>Client.layer])`.
- Map edges in `standard.json`: `server/main` gains `server/<name>` in its `mayUse`, and `ui/shell` gains
  `ui/<name>`.

## Deleting hello

Once your first feature works, delete hello:

1. Delete the folders `apps/server/src/hello/` and `apps/ui/src/hello/`, and `protocol/src/hello.test.ts`.
2. Delete `Hello`, `HelloPayload`, `HelloSuccess` and `HelloRpcs` from `protocol/src/index.ts`, and `HelloClient`
   from `apps/ui/src/platform/` (its `index.ts` and `testing/`), or replace them with your feature's own.
3. `apps/ui/src/platform/platform.test.ts` tests `HelloClient` through `HelloClient.layerAt(url)`: point it at your
   feature's client's `layerAt`. Keep its cases for no server ("Can't reach the server."), a refused request (4xx)
   and a server failure (5xx): they test the platform's error messages, which stay when hello goes.
4. In `standard.json`, delete the modules `server/hello` and `ui/hello`, and every `mayUse` entry naming them.
5. In `apps/server/src/main.ts`, drop `HelloLive` and `HelloRpcs`. In `apps/ui/src/shell/`, drop `HelloClient.layer`
   from `main.ts`, and take `Hello` out the way it was wired in:
   - mounted on its own: drop the `BrowserHost.mount(Hello, …)` call, and the element it mounted on in `index.html`
     if no other feature uses it;
   - in a parent component: drop `Hello(h, {})` from the parent's view, and its import.
6. Run `pnpm check`. It names whatever is left unused (an edge, an export, a file): delete it.

## Updates

The template and `@standard/rules` share one version: the tag this project was made from, recorded in
`.copier-answers.yml`. Don't edit the `@standard/rules` pin by hand. Move both together with
`uvx --from copier==9.19.1 copier update`, then `pnpm install` and `pnpm check`. If `standard_source` in
`.copier-answers.yml` is still a `git+ssh` URL, add `-d standard_source=git+https://github.com/rileylum/standard.git`
to the update, or CI can't install the pin. The rules package's changelog,
`node_modules/@standard/rules/CHANGELOG.md`, says what each version needs from an upgrade. Update between sessions:
the files it changes are protected, so a stop in a session it ran in fails on them (see Guards). If the person made
this change, leave it and tell them; protected changes belong between sessions or through the prompt.
