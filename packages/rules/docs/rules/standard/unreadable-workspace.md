---
id: standard:unreadable-workspace
fix: Make pnpm-workspace.yaml one YAML mapping, with packages: a list of glob strings; pnpm refuses the file as it is too.
adr: dependencies
since: 0.3.8
---

# standard:unreadable-workspace

Reported on the root `pnpm-workspace.yaml`, at the line `check` can't read. It is an error, except for an unsupported
`packages:` glob, which is a warning.

**What it catches:** `check` reads the root `pnpm-workspace.yaml` with the `yaml` package, as pnpm reads it: flow
lists on one line or several, quoted entries, comments, anchors, aliases and merge keys (`<<`) are all read. Two
things come from it: the `packages:` globs, whose package roots get the `*.config.*` exemption from
`standard:unmapped-file`, and the `overrides`, which are held to `standard:unpinned-dependency`. When `check` can't
read the file, it can tell neither, so it says so instead of passing the file unread:

- **error**: the file isn't valid YAML (the message gives the parser's error, such as `Map keys must be unique`
  for a key written twice); an alias names no anchor before it; the file holds a second document (`---`); its top
  level isn't a mapping; or `packages:` isn't a list of non-empty strings (`packages: apps/*`). pnpm refuses each of
  these too. When only `packages:` is wrong, the overrides are still read and checked.
- **warning**: a `packages:` glob uses syntax `check` can't match (it reads `*`, `?`, `**` and `{a,b}`, and a
  leading `!`), such as `!apps/[w]eb`. pnpm reads the file, so `check` doesn't fail on it, but it exempts no package
  root's `*.config.*` files, so they are reported as `standard:unmapped-file`.

An empty `packages:` or `overrides:` is read as absent, as pnpm reads it. An override whose value isn't a string,
or an `overrides:` that isn't a mapping, is `standard:unpinned-dependency` at its line, not this rule.

**Example:** `check can't read pnpm-workspace.yaml here, so it can't tell which folders are packages or what the file overrides: packages: isn't a list of globs`

**Fix:** make `pnpm-workspace.yaml` one YAML mapping, with `packages:` a list of glob strings
(`packages: [apps/*]`, or one `- apps/*` per line). For the warning, write the glob with `*`, `?`, `**` and `{a,b}`
only, or leave the configs reported as unmapped.

**Baselinable:** No: `standard:*` rules are never baselined.

**Why:** [dependencies](../../adr/dependencies.md).
