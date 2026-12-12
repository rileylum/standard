---
id: standard:unpinned-dependency
fix: Pin the dependency to the exact version you have installed (e.g. "1.2.3", no ^ or ~), or a git dependency to a v<semver> tag (#v1.2.3) or a full 40-character commit sha.
adr: dependencies
since: 0.1.0
---

# standard:unpinned-dependency

Reported on a `package.json`, at the dependency's line.

**What it catches:** a dependency, devDependency or optionalDependency, in any `package.json` git sees under the
root, whose spec can resolve to more than one version: `^1.2.0`, `~1`, `>=2`, `*`, `latest` or any other tag or
range; a git URL with no ref, `#semver:…`, a branch (`#main`), a short sha, or a tag that isn't `v<semver>`. A
branch or a loose tag can move, so the same `package.json` would install different code. A fragment with more than
one ref (`#v1.0.0&main`) or a `semver:` part beside a ref is reported too: pnpm installs the last ref or resolves the
range, so the tag beside it would only look pinned.

**Allowed:** an exact version (`1.2.3`, prereleases included), `workspace:*`, `npm:<name>@<exact>`, `file:` and
`link:` paths, and a git dependency pinned to a full 40-character commit sha or a `v<semver>` tag:
`git+ssh://…/standard.git#v0.1.0&path:packages/rules` (the tag may come before or after `path:`). A git dependency
is a `git+<protocol>:` or `git:` URL, an `http(s)://` URL to a `.git` repository (`https://…/standard.git#v0.1.0`),
a host shorthand such as `github:org/repo`, or `org/repo`; any other `http(s)://` URL is a tarball, which can't be
pinned this way.
`@standard/rules` itself must name a release, because the baseline growth check reads the standard's version from
its spec: a `v<semver>` tag, an exact version (`0.1.0`) or `npm:@standard/rules@<exact>`. A commit pin or a
`file:`/`link:` path names no version, so they are reported too; `workspace:*` is allowed, for the standard's own
repo. For `@standard/rules` the finding's fix names a release tag only, never a commit sha.
`peerDependencies` are not checked: a peer range states what a package works with, not what gets installed.

**Overrides:** an override replaces a dependency's spec for the whole install, so `check` holds every override pnpm
reads to the same rules, at its line: the root `package.json`'s `pnpm.overrides` and `resolutions`, and the root
`pnpm-workspace.yaml`'s `overrides` (`"@standard/rules": "0.1.0"` with an override to a branch is reported at the
override). An override to `-` (remove the dependency) or `$name` (the version the root declares) installs nothing
new. `check` reads `pnpm-workspace.yaml` with the `yaml` package, as pnpm reads it: block or flow style, quotes,
comments, anchors, aliases and merge keys (`<<`; a merged override is reported at its line in the anchored
mapping). An override whose value isn't a string (a nested mapping, a number such as `a: 1`, an empty value) and an
`overrides:` that isn't a mapping are reported here, since `check` can't tell what they install. A file `check`
can't read at all is [`standard:unreadable-workspace`](unreadable-workspace.md). Run `check` from the workspace
root: it reads neither file above `--root`.

**Fix:** replace the spec with the exact version in your lockfile, and keep it exact when you upgrade.

**Baselinable:** No: `standard:*` rules are never baselined.

**Why:** [dependencies](../../adr/dependencies.md).
