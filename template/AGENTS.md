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
  `apps/server/src/main.ts` and `apps/ui/src/shell/` are the composition roots: they wire the runtime (Node, the
  page's `document`) and the layers together, and hold no feature logic.

## The example module: hello

`hello` is one feature end to end. Copy its shape for a new feature:

- `protocol/src/index.ts` declares the `Hello` RPC (Schema only), and `protocol/src/hello.test.ts` round-trips it.
- `apps/server/src/hello/` handles it (`HelloLive`), tested through its `index.ts`.
- `apps/ui/src/hello/` calls it through `HelloClient` in `apps/ui/src/platform/` and renders the greeting with
  the kit in `apps/ui/src/shared/ui/`. Its test uses `HelloClientTest` from `apps/ui/src/platform/testing/`.
- `apps/server/src/main.ts` and `apps/ui/src/shell/main.ts` wire it in.

A new feature `<name>` gets the folders `apps/server/src/<name>/` and `apps/ui/src/<name>/`, the modules
`server/<name>` and `ui/<name>` in `standard.json` (with the edges they need), and one line in each `main.ts`.

## Deleting hello

Once your first feature works, delete hello:

1. Delete the folders `apps/server/src/hello/` and `apps/ui/src/hello/`, and `protocol/src/hello.test.ts`.
2. Delete `Hello`, `HelloPayload`, `HelloSuccess` and `HelloRpcs` from `protocol/src/index.ts`, and `HelloClient`
   from `apps/ui/src/platform/` (its `index.ts` and `testing/`), or replace them with your feature's own.
3. In `standard.json`, delete the modules `server/hello` and `ui/hello`, and every `mayUse` entry naming them.
4. In `apps/server/src/main.ts`, drop `HelloLive` and `HelloRpcs`; in `apps/ui/src/shell/main.ts`, drop the
   `BrowserHost.mount(Hello, …)` call.
5. Run `pnpm check`. It names whatever is left unused (an edge, an export, a file): delete it.

## Updates

The template and `@standard/rules` share one version: the tag this project was made from, recorded in
`.copier-answers.yml`. Don't edit the `@standard/rules` pin by hand. Move both together with
`uvx --from copier==9.19.1 copier update`, then `pnpm install` and `pnpm check`. The rules package's changelog,
`node_modules/@standard/rules/CHANGELOG.md`, says what each version needs from an upgrade.
