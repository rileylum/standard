# check --affected

`check --affected` runs the narrowing engines on the files your branch changed, not the whole project.

## Which files

The changed set is:

- every file that differs between the **merge-base** of `HEAD` and the base branch and your working tree
  (committed, staged or not), plus
- every untracked file git doesn't ignore.

A renamed file counts under its new path. Deleted files aren't in the set, since there's nothing left to lint, but
`check` notes them: a deletion can change the verdict on files that remain (below). The base branch is `main`;
`--base <ref>` picks another. When the clone has no local branch by that name but has `origin/<base>` (a CI checkout
of a pull request, usually), `check` measures from `origin/<base>`. Commits that landed on the base after you branched aren't yours, so they
aren't in the set.

## What narrows

| Engine | Under --affected |
| --- | --- |
| oxlint | only the changed files |
| fallow | `--changed-since <merge-base commit>`, unless `standard.json`, any `package.json`, `tsconfig.json` or a config it extends changed, or a file was deleted: then the whole project. A map edit can change the verdict on every import, a `package.json` decides entry points and dependencies, a `paths` alias in the TypeScript config decides where an import goes, and a deleted file may have been the last user of an export or a file |
| tsgo, effect-tsgo | the whole project, always: a changed export can break a file nobody edited |
| unused-dependency, pins, inline suppressions | the whole project, always |

The baseline still applies. `--save-baseline` is refused under `--affected` (exit 2), because a scoped run
would erase counts for files it didn't look at.

Known limit: fallow's `--changed-since` reports only on changed files. An edit that removes the last use of an
export in another file (rather than deleting the file that used it) leaves that export's `fallow:unused-export`
unreported until a full run. CI runs `check` on the whole project, so it's caught there.

## Errors

`check` needs a git repository in every mode: it lists the project's files through git. Outside a git work tree
it stops with exit 2 and says so. Run `git init` and commit, or run `check` from inside the repository.

`--affected` also needs the base branch's history: `git merge-base HEAD <base>` must find a common commit. When it
can't (a shallow CI checkout, usually), `check` stops with exit 2 and lists the ways out: pass `--base <ref>` naming
the base branch as the checkout has it (`--base origin/main`), fetch the base branch with its history
(`fetch-depth: 0`), or check the whole project without `--affected`.
