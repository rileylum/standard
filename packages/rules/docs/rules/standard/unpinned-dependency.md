---
id: standard:unpinned-dependency
fix: Pin the dependency to the exact version you have installed (e.g. "1.2.3", no ^ or ~), or a git dependency to a tag or commit (#v1.2.3).
adr: dependencies
since: 0.1.0
---

# standard:unpinned-dependency

Reported on a `package.json`, at the dependency's line.

**What it catches:** a dependency, devDependency or optionalDependency, in any `package.json` git sees under the
root, whose spec can resolve to more than one version: `^1.2.0`, `~1`, `>=2`, `*`, `latest` or any other tag or
range, a git URL with no `#<tag or sha>`, or `#semver:…`.

**Allowed:** an exact version (`1.2.3`, prereleases included), `workspace:*`, `npm:<name>@<exact>`, `file:` and
`link:` paths, and a git dependency pinned to a ref: `git+ssh://…/standard.git#v0.1.0&path:packages/rules`.
`peerDependencies` are not checked: a peer range states what a package works with, not what gets installed.

**Fix:** replace the spec with the exact version in your lockfile, and keep it exact when you upgrade.

**Baselinable:** No: `standard:*` rules are never baselined.

**Why:** [dependencies](../../adr/dependencies.md).
