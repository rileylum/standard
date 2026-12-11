---
id: standard:unreadable-workspace
fix: Fix what the message names; each finding carries the fix for its reason, listed in this rule's doc.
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

- **error**: the file isn't valid YAML (the message gives the parser's error), an alias names no anchor before it, or
  a merge key brings in something other than mappings (`<<: foo`); the file holds a second document (`---`); its top
  level isn't a mapping; a key is written twice, at the top level or in `overrides:` (`1` and `"1"` are one key, as
  pnpm reads them); a top-level key is a list or mapping; its aliases and merge keys take more than 10 000
  resolutions, as the `yaml` package counts them (an alias inside an aliased value multiplies, and a mapping merged
  into itself never ends); or `packages:` isn't a list (`packages: apps/*`), or an entry of it isn't a non-empty
  string, reported at the entry's line. pnpm refuses most of these too. It reads a list or mapping as a key (it turns
  it into text), aliases past the limit, and some YAML that isn't valid, since its parser is looser: a flow list, flow
  mapping or quoted text whose lines are indented with tabs or not at all, or a comment with no space before its `#`.
  When only `packages:` is wrong, the overrides are still read and checked.
- **warning**: a `packages:` glob uses syntax `check` can't match (it reads `*`, `?`, `**` and `{a,b}`, and a
  leading `!`), such as `!apps/[w]eb`. pnpm reads the file, so `check` doesn't fail on it, but it exempts no package
  root's `*.config.*` files, so they are reported as `standard:unmapped-file`.

An empty or falsy `packages:` or `overrides:` (`false`, `""`) is read as absent, as pnpm reads it. An override whose
key is a list or mapping or whose value isn't a string, or an `overrides:` that isn't a mapping, is
`standard:unpinned-dependency` at its line, not this rule.

**Example:** `check can't read pnpm-workspace.yaml here, so it can't tell which folders are packages: packages: isn't a list of globs`.
When the file itself can't be read, the message says so of its overrides too: `…which folders are packages or what the
file overrides: Map keys must be unique`.

**Fix:** each finding carries the fix for its reason:

| Reason (the message's end) | Fix |
| --- | --- |
| the parser's error, `Unresolved alias …` or `Merge sources must be maps …` | Fix the YAML at this line; it isn't valid, even if pnpm reads it. |
| `the top level isn't a mapping` | Make the file one YAML mapping, with keys such as `packages:` and `overrides:`. |
| `a second document starts here` | Keep the file to one YAML document: remove this `---` and move what follows into the first. |
| `Map keys must be unique` | Write each key once (`1` and `"1"` are the same key). |
| `its aliases and merge keys take more than 10 000 resolutions` | Use fewer aliases and merge keys, writing repeated values out (check follows at most 10 000, and nested ones multiply), and never merge a mapping into itself. |
| `a key here isn't a name …` | Write each key as a plain name, such as `overrides:`, not a list or mapping. |
| `packages: isn't a list of globs` | Write `packages:` as a list of glob strings, as `packages: [apps/*]` or one `- apps/*` per line. |
| `this packages: entry isn't a glob string` | Write this entry as a glob string, such as `apps/*`, or remove it; pnpm refuses the file as it is too. |
| the warning: a glob check can't match | Write the glob with `*`, `?`, `**` and `{a,b}` only, or leave the configs reported as unmapped. |

**Baselinable:** No: `standard:*` rules are never baselined.

**Why:** [dependencies](../../adr/dependencies.md).
