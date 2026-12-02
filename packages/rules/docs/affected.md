# check --affected

`check --affected` runs the narrowing engines on the files your branch changed, not the whole project.

## Which files

The changed set is:

- every file that differs between the **merge-base** of `HEAD` and the base branch and your working tree
  (committed, staged or not), plus
- every untracked file git doesn't ignore.

Deleted files are left out, and a renamed file counts under its new path. The base branch is `main`;
`--base <ref>` picks another. Commits that landed on the base after you branched aren't yours, so they
aren't in the set.

## What narrows

| Engine | Under --affected |
| --- | --- |
| oxlint | only the changed files |
| fallow | `--changed-since <merge-base commit>` |
| tsgo, effect-tsgo | the whole project, always: a changed export can break a file nobody edited |
| unused-dependency, pins, inline suppressions | the whole project, always |

The baseline still applies. `--save-baseline` is refused under `--affected` (exit 2), because a scoped run
would erase counts for files it didn't look at.

## Errors

Outside a git work tree there is no merge-base, so `--affected` fails with `NotAGitRepo` (exit 2). Run
plain `check` there instead.
