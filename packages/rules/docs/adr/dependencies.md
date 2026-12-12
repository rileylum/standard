# ADR: dependencies are exact pins; effect is an exact 4.x; typescript is the standard's

Status: accepted · Since: 0.1.0

## Context

A range lets the same commit install different code on different days, so a green `check` stops meaning the same
thing. The standard pins its own engines exactly for the same reason, fallow and Effect included. Two packages cross from the standard into the
project: `effect`, which the project's code is written in, and `typescript`, which `effect-tsgo diagnostics` finds
in the project's own `node_modules` rather than in the standard's install.

## Decision

- `check` reads every `package.json` git sees under the root. Each `dependencies`, `devDependencies` and
  `optionalDependencies` entry must be pinned: an exact version, `workspace:*`, a local `file:`/`link:` path, an
  `npm:` alias at an exact version, or a git dependency whose ref is a full 40-character commit sha or a `v<semver>`
  tag (with or without `&path:…`). Branches, short shas and other tags can move. Anything else is
  `standard:unpinned-dependency`. `@standard/rules` must name a release, because the baseline growth check reads
  the standard's version from its spec (a rule's `since` is compared with that version): a `v<semver>` tag, an
  exact version or an `npm:` alias at one. A commit pin or a `file:`/`link:` path is reported; `workspace:*` is
  allowed for the standard's own repo. Both checks read specs through one parser, `src/spec`. `peerDependencies` state compatibility, not what is installed, and are not
  checked.
- pnpm overrides replace a dependency's spec for the whole install, so they are held to the same rules: the root
  `package.json`'s `pnpm.overrides` and `resolutions`, and the root `pnpm-workspace.yaml`'s `overrides` (npm's own
  `overrides` field, which pnpm doesn't read, isn't). An override of `@standard/rules` must name a release like a
  declared spec, and the growth check reads the standard's version from the override pnpm applies; when it can't read
  the base's `pnpm-workspace.yaml`, it takes the installed version, so no rule counts as new, and a warning says so,
  rather than trust a version an override may replace. `check` reads the file with the `yaml` package, as pnpm reads it
  (flow style, comments, anchors, aliases and merge keys included), and reports what it can't read: an override whose
  value isn't a string as `standard:unpinned-dependency`, and the file itself (invalid YAML, not one mapping, a
  `packages:` that isn't a list of globs) as `standard:unreadable-workspace`.
- `effect` must be an exact 4.x version wherever it is declared or overridden: `standard:effect-version`.
- The root `package.json` must declare `typescript` at exactly the version the standard pins:
  `standard:typescript-version`.
- None of the three can be baselined: they are about the whole install, and fixing them is one line.

## Consequences

- Upgrading any dependency is an explicit edit with an exact version, and shows up in review.
- When a release of the standard bumps TypeScript, every consumer bumps its own `typescript` in the same change; the
  changelog says so.
- Whether a pinned version exists on the registry is not checked: that needs the network, and `check` is offline.
