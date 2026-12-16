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

- **error**: the file isn't valid YAML (the message gives the parser's error), an alias names no anchor before it or
  an item of an ordered map (`!!omap`, `!!pairs`), a merge key brings in something other than mappings (`<<: foo`);
  the file holds a second document (`---`); its top level isn't a mapping; a key is written twice, at the top level or
  in `overrides:` (`1` and `"1"` are one key, as pnpm reads them); a top-level key is a list or mapping; it is longer
  than 1 000 000 characters, its aliases and merge keys take more than 10 000 resolutions (each alias is one, the
  aliases inside an aliased value count again each time it is named, and so do the entries of a list a merge key names;
  a mapping merged into itself never ends), its merge keys bring in more than 1 000 000 keys, its ordered maps have more
  than 10 000 entries in total, or it is nested too deep to read;
  or `packages:` isn't a list (`packages: apps/*`, `packages: false`), or an entry of it isn't a non-empty string,
  reported at the entry's line.
  pnpm refuses most of these too. It reads a list or mapping as a key (it turns it into text), an alias to an ordered
  map's item, files past these limits (one nested too deep only up to about 1 650 to 2 250 levels), and some YAML that
  isn't valid, since its parser is looser: a flow list, flow mapping or quoted text whose lines are indented with tabs or
  not at all, or a comment with no space before its `#`.
  When only `packages:` is wrong, the overrides are still read and checked.
- **warning**: a `packages:` glob uses syntax `check` can't match (it reads `*`, `?`, `**`, `{a,b}` and a
  leading `!`), such as `!apps/[w]eb`, or is past one of two caps:
  - **too long**: the glob is longer than 1 024 UTF-16 code units, a leading `!` included. It isn't expanded. Its
    syntax is checked first, so a long glob `check` can't match gets the warning above instead.
  - **too many expansions**: the file's globs expand to more than 8 192 globs in all. Each `{a,b}` group multiplies
    its glob's expansions by its options (`apps/{a,b}{c,d}` is 4), and every glob counts at least 1, a refused one
    included. `check` counts them before it expands any, so the glob whose count takes the file past 8 192 is named,
    and so is each glob after it; the globs before it are within the cap.

  pnpm reads the file, so `check` doesn't fail on it, but no package root is exempt: a file with any of these warnings
  exempts no package root's `*.config.*` files, so they are reported as `standard:unmapped-file`. A warning past a cap
  echoes the glob's first 120 characters (119 if the 120th is an emoji's first half), then how many more it has.

A `packages:` with no value, `null` or `""` is read as absent, as pnpm reads it, and so is an `overrides:` with one of
those, `false`, `0` or `.nan`; pnpm refuses `packages: false` and `packages: 0`, and so does `check`. An override whose
key is a list or mapping or whose value isn't a string, or an `overrides:` that isn't a mapping, is
`standard:unpinned-dependency` at its line, not this rule.

**Limits:** reading takes time and memory in proportion to the file's size, whatever its shape. A 1 MB file takes up to
about 5 s of CPU per read (garbage collection included), nearly all of it in the `yaml` package, and up to about 950 MB of
memory. The worst are full of small flow lists, one inside the other (`[[[]]], [[[]]], …`): 3 to 4 s and that much memory,
and up to 5 s with an ordered map at its limit (below) beside them. YAML errors add little, though the parser reads on past
the first. A plain mapping of that size takes about 1 s and 350 MB. `check` reads the file once a run, and
`--fail-on-baseline-growth` can read the base ref's copy too. There is no limit on the number of keys, but there is one on
the file's length, which bounds all of this, four on what would take more time or memory than that, and one on depth:

- **1 000 000 characters**: UTF-16 code units, not bytes, as everywhere in this doc, so an emoji is two. A longer file
  isn't parsed at all: it is refused on line 1, whatever it holds. pnpm has no such limit.
- **10 000 alias resolutions**, counted as above.
- **1 000 000 keys brought in by merge keys**, across the mappings `check` reads (the top level, `overrides:` and what
  they merge). A key counts each time a merge key brings it in, even if the mapping already holds it; a mapping merged
  again into the same one counts once. Without the limit, many mappings that each merge one wide mapping would copy its
  keys once each. pnpm copies them too, so it reads such a file slowly.
- **10 000 entries in ordered maps** (`!!omap` and `!!pairs`), all those in the file together, because the parser
  compares each key of an `!!omap` with every one before it. One `!!omap` of 10 000 entries can take nearly 2 s by itself.
- **1 000 flow lists and mappings** (`[…]` and `{…}`) open at once. A file with more isn't parsed: it is refused as nested
  too deep, at the line of the bracket too many. One that is never closed counts to the end of the file, because the
  parser keeps it in memory until then: 1 MB of `[` would take 1 GB or more. `check` can't read a valid file nested that
  deep anyway (see depth, below).
- **Depth**: when the parser runs out of stack, the file is refused as nested too deep. That isn't a fixed number of
  levels: it depends on where `check` runs, how much stack is left there and how the lists and mappings are written. It
  can happen from about 750 levels, and a file can be refused at one depth and read at a slightly greater one, so
  cutting a few levels may not be enough: nest a few hundred levels at most. pnpm's parser reads deeper files, about
  1 650 to 2 250 levels depending on how they are written, and then runs out of stack too
  (`Maximum call stack size exceeded`): pnpm 10.32.1 fails on flow lists (`[[…]]`) at about 1 650 levels, and on block
  lists at about 2 250.

**Example:** `check can't read pnpm-workspace.yaml here, so it can't tell which folders are packages: packages: isn't a list of globs`.
When the file itself can't be read, the message says so of its overrides too: `…which folders are packages or what the
file overrides: Map keys must be unique`.

**Fix:** each finding carries the fix for its reason:

| Reason (the message's end) | Fix |
| --- | --- |
| the parser's error, `Unresolved alias …` or `Merge sources must be maps …` | Fix the YAML in `pnpm-workspace.yaml` at this line; it isn't valid, even if pnpm reads it. |
| `the top level isn't a mapping` | Make `pnpm-workspace.yaml` one YAML mapping, with keys such as `packages:` and `overrides:`; pnpm refuses the file as it is too. |
| `a second document starts here` | Keep `pnpm-workspace.yaml` to one YAML document: remove this `---` and move what follows into the first; pnpm refuses the file as it is too. |
| `Map keys must be unique` | Write each key once in `pnpm-workspace.yaml` (`1` and `"1"` are the same key); pnpm refuses the file as it is too. |
| `it is longer than 1 000 000 characters` | Keep `pnpm-workspace.yaml` to 1 000 000 characters at most; pnpm reads longer files, but check refuses them as too costly to read. |
| `its aliases and merge keys take more than 10 000 resolutions` | Use fewer aliases and merge keys in `pnpm-workspace.yaml`, writing repeated values out (check follows at most 10 000, and nested ones multiply), and never merge a mapping into itself; pnpm reads the file, but check refuses it. |
| `its merge keys bring in more than 1 000 000 keys` | Merge smaller mappings in `pnpm-workspace.yaml`, or merge them in fewer places, so merge keys bring in at most 1 000 000 keys; pnpm reads the file, but check refuses it as too costly to read. |
| `its ordered maps (!!omap and !!pairs) have more than 10 000 entries in total` | Keep the ordered maps in `pnpm-workspace.yaml` to 10 000 entries in total, or write them as plain mappings; pnpm reads the file, but check refuses it as too costly to read. |
| `it is nested too deep to read` | Nest the lists and mappings in `pnpm-workspace.yaml` less deep, a few hundred levels at most; they are nested deeper than check reads. It refuses more than 1 000 flow lists and mappings open at once, and can run out of stack at fewer levels, depending on where it runs. pnpm reads deeper files, about 1 650 to 2 250 levels depending on how they are written, and then runs out of stack too (flow lists at about 1 650). |
| `a key here isn't a name …` | Write each key of `pnpm-workspace.yaml` as a plain name, such as `overrides:`, not a list or mapping; pnpm turns such a key into text, but check can't tell which key it is. |
| `packages: isn't a list of globs` | Write `packages:` as a list of glob strings, as `packages: [apps/*]` or one `- apps/*` per line. |
| `this packages: entry isn't a glob string` | Write this entry as a glob string, such as `apps/*`, or remove it; pnpm refuses the file as it is too. |
| the warning: a glob check can't match | Write the glob with `*`, `?`, `**`, `{a,b}` and a leading `!` only, or leave the configs reported as unmapped. |

The warnings for a glob past a cap (`longer than check reads (1 024 UTF-16 code units)`, or `takes it past` 8 192
expansions) carry their own fix: Write the glob with `*`, `?`, `**`, `{a,b}` and a leading `!` only, keep each glob
to at most 1 024 characters and the file's expansions to at most 8 192, or leave the configs reported as unmapped.
Until then, the `standard:unmapped-file` errors for configs at a package's root come from this warning.

**Baselinable:** No: `standard:*` rules are never baselined.

**Why:** [dependencies](../../adr/dependencies.md).
