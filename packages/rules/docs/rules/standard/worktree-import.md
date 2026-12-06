---
id: standard:worktree-import
fix: Import the project's own copy instead. To use what the worktree holds, bring it into the project first (merge, cherry-pick or copy it in), where check sees it.
adr: guards
since: 0.3.0
---

# standard:worktree-import

Reported on each project file that brings in a file inside a linked git worktree under the project (an import, or a
`/// <reference>`), with no line. `check` reports it only when such a worktree exists.

**What it catches:** a linked git worktree inside the project's folder (a Claude Code subagent's under
`.claude/worktrees/`, or one a person or tool makes with `git worktree add`) is another checkout of the project, not
part of it. `check` leaves it out: oxlint and fallow don't see its files, and they're in no module of the map. The
guard judges an edit there as an edit to that copy, so a session whose Owns list grants `src/**` may write the
worktree's `src/` too. Code the project imported from a worktree would run unlinted and outside every boundary, and
could have been written where the session's Owns list allowed it. So `check` asks TypeScript which files the
project's program reaches (`tsc --listFilesOnly --explainFiles`, which reads a folder whatever `.gitignore` says) and
reports each file outside every worktree that brings in one inside a worktree. A worktree's own files may import
each other.

**Example:** `src/index.ts brings in lib/src/evil.ts (imported via "../lib/src/evil.ts"), which is inside lib/, a linked git worktree: another checkout of the project, which check leaves out.`

**Fix:** import the project's own copy of the file. If the worktree holds work the project needs, bring it into the
project first, by a merge, a cherry-pick or a copy, where `check` and the guard's Stop judge it like any other change.
If the folder isn't meant to be a worktree, remove it from git's list (`git worktree remove`, or move it out of the
project with `git worktree move`).

**Baselinable:** No: `standard:*` rules are never baselined.

**Why:** [guards](../../adr/guards.md).
