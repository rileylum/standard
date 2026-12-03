---
id: standard:ignored-file
fix: This file is committed but an ignore file hides it from the checks; remove it from git or from the ignore file.
adr: context-map
since: 0.1.0
---

# standard:ignored-file

Reported on each committed file that an ignore rule matches, with no line.

**What it catches:** fallow finds the project's files by walking the tree, and it skips whatever `.gitignore` and
`.ignore` files match, committed or not; no flag turns that off. A committed file they match is unchecked by fallow:
an import in it that `standard.json` forbids, a module cycle through it and its unused code all go unreported, and
`check` passes. So `check` reports every tracked file that a git ignore rule (`.gitignore` files,
`.git/info/exclude` or the global excludes file, as `git ls-files --cached --ignored --exclude-standard` lists them) or
a `.ignore` file matches. Every kind of file counts, not only source files, and `--affected` checks the whole tree.

A file matched only by your global excludes file (git's `core.excludesFile`) is reported on your machine and not in
CI, which doesn't share it; fallow skips it on your machine too.

**Example:** `src/platform/sneaky.ts is committed, but a .ignore file matches it, so fallow doesn't see it: its imports aren't checked against standard.json, and its unused code isn't reported.`

**Fix:** either the file belongs in the project, and you remove the ignore rule that matches it (or narrow it, or
add a `!path` exception), or it doesn't, and you remove it from git (`git rm --cached <file>`).

**Baselinable:** No: `standard:*` rules are never baselined.

**Why:** [context-map](../../adr/context-map.md).
