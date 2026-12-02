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
| fallow | `--changed-since <merge-base commit>`, unless `standard.json` changed: then the whole project, because a map edit can change the verdict on every import |
| tsgo, effect-tsgo | the whole project, always: a changed export can break a file nobody edited |
| unused-dependency, pins, inline suppressions | the whole project, always |

The baseline still applies. `--save-baseline` is refused under `--affected` (exit 2), because a scoped run
would erase counts for files it didn't look at.

## Errors

`check` needs a git repository in every mode: it lists the project's files through git. Outside a git work tree
it stops with exit 2 and says so. Run `git init` and commit, or run `check` from inside the repository.

`--affected` also needs the base branch's history: `git merge-base HEAD <base>` must find a common commit. When it
can't (a shallow CI checkout, usually), `check` stops with exit 2 and lists the ways out: fetch the base branch with
its history (`fetch-depth: 0`), pass `--base <ref>` naming a ref the checkout has, or check the whole project
without `--affected`.
