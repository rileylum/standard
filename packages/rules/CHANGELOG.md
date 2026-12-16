# Changelog

Releases of `@standard/rules` are git tags (`v<version>`) on this repo; consumers install a tag as a git
dependency (see the README). Versions follow this meaning:

- **patch**: messages, docs, false-positive fixes.
- **minor**: new or stricter rules, engine bumps.
- **major**: changes to `standard.json` or the CLI.

Every entry lists each rule it adds or makes stricter. A rule that can be baselined comes with the command that
baselines it, so upgrading never breaks a build: run it once in the upgrading change, and commit
`.standard/baseline.json` with the upgrade. A rule that can't be baselined (`ts:*`, Effect diagnostics at error
severity, `standard:*`) comes with its fix steps instead: fix those findings before upgrading.

The growth check accepts new baseline entries for a rule only in the change that upgrades past that rule's
`since` version (`docs/rules/<engine>/<rule>.md`), so run the commands in that change, not later.

An engine bump can make an existing rule stricter (a newer fallow that finds more unused exports, say). So a
release that changes an engine's version (`typescript`, `@effect/tsgo`, `oxlint`, `oxlint-tsgolint`,
`@cloudflare/oxlint-config` or `fallow`) since the previous tag moves `since` to the new version for each rule the
bump makes stricter, and lists those rules here like new ones, so upgrading can baseline their new findings. A bump
that makes no rule stricter says so in its entry with a line `no-stricter: <package>`, e.g. `no-stricter: oxlint`.
The release script (`pnpm release`) refuses an engine bump with neither.

## 0.11.0 — 2026-12-16

Since 0.10.0. No rule is new and no engine moved. `standard:unreadable-workspace` is stricter, so the version is a
minor: it now warns on a `packages:` glob past either of two caps, which the previous release read and pnpm reads. That
warning isn't baselinable (`standard:*` rules never are), so fix it before upgrading: write the glob with `*`, `?`,
`**`, `{a,b}` and a leading `!` only, keep each glob to at most 1 024 characters and the file's expansions to at most
8 192, or leave the configs reported as unmapped. While the warning stands, no package root is exempt, so
`standard:unmapped-file` errors follow for configs at a package's root.

**To upgrade**, run `copier update`, `pnpm install` (commit the updated `pnpm-lock.yaml`) and `pnpm check`. If it
reports `standard:unreadable-workspace` at a `packages:` glob, fix that glob as above and run `pnpm check` again. Then
run `pnpm test`. A workspace whose globs are within both caps sees no change.

- Check: a `packages:` glob with many `{a,b}` groups no longer takes gigabytes of memory or aborts node. `check` built
  every expansion first (each group doubles them), and did it twice: 22 groups took 44 s and 1.9 GB, and node aborted
  on a smaller heap. Now each glob's expansions are counted before any is built. A file whose globs expand to more
  than 8 192 in all gets one warning for the glob that takes it past, and for each later one, at its line.
- Check: a glob longer than 1 024 UTF-16 code units is refused the same way, as too long, without being expanded.
- Check: each glob is read once, where it was read twice. Its syntax is checked before it is expanded; the globs
  refused as unsupported are the same as before, with the same message and fix.
- Check: a warning past a cap echoes the glob's first 120 UTF-16 code units, then how many more it holds.
- Not changed: matching. A glob of many `**` segments can still take seconds against a deep tree; that is a separate
  item.
- Docs: the rule's doc gives both caps and the fix.

## 0.10.0 — 2026-12-15

Since 0.9.0. No rule is new or stricter, no engine moved, and there is nothing to baseline. The version is a minor
for a new command, `mutants`. It adds no dependency: it runs the fallow 3.52.0 this package already pins.

**To upgrade**, run `copier update`, `pnpm install` (commit the updated `pnpm-lock.yaml`), `pnpm check` and
`pnpm test`. Nothing runs `mutants` by itself.

- **`mutants`**, a new bin: `pnpm exec mutants --base main [--vitest-project <name>] [--max 60] [--format human|json]`.
  It runs `fallow mutation` on the lines the branch changed since its merge-base with `--base`, in a scratch clone of
  HEAD with its own offline install, and reports which mutants the tests don't kill: killed, survived, timeout, error,
  no coverage (no test runs the line) and pruned, each counted apart. It also finds the tests the branch adds, runs each
  test file that holds one 10 times, and says whether fallow named each test as a killer. It is advice: it exits 0
  whatever the report says, and 2 when there is no report or fallow couldn't run (the report is printed then, and says
  why). It takes minutes, so neither the guard's check at Stop nor CI runs it. The tests run with your rights, your network and the tokens in your environment, in a scratch clone
  with no remote; `--help` says what that allows.
- The CPU budgets of `spec.workspace` (`workspace-speed.test.ts`) run by themselves now, as the vitest project `speed`:
  `pnpm test:speed`, which CI runs after `pnpm test`, and after the real tests in `pnpm test:real`. Beside the other unit
  tests, a thread's CPU time grew with the suite and with the machine's load.

## 0.9.0 — 2026-12-15

Since 0.8.0. No rule is new or stricter, no engine moved, and there is nothing to baseline. The version is a minor
because the standard, and every project made from its template, now needs **Node 24.22.1 or later within 24**, where
any Node 24 would do before. The other changes are to the template: a test, and which Node 24 its CI takes.

**To upgrade**, update Node to 24.22.1 or a later 24 first, wherever the project's tests or its server run. Then run
`copier update`, `pnpm install` (commit the updated `pnpm-lock.yaml`), `pnpm check` and `pnpm test`.

- **Node 24.22.1 or later within 24**, because an earlier Node 24 can corrupt what the apps send each other. Its
  `JSON.parse` can take an object key that JSON escapes (one with a quote, a backslash or a control character in it)
  for another that it read in the same place before. To see whether a Node has the bug, run this with it, as a script
  or in its REPL. Node 24.13.0 has it:

  ```js
  JSON.parse(String.raw`{"a":0,"\\":1}`)
  console.log(JSON.parse(String.raw`{"a":0,"\t":1}`)) // { a: 0, '\\': 1 } with the bug, { a: 0, '\t': 1 } without
  ```

  The server reads every request with it, so a handler can get a payload with a wrong key in it, and nothing reports
  that. Node 24.22.1 has the fix. `engines` now asks for `^24.22.1`, in this package and in the project's own
  `package.json`: with any other Node, pnpm warns and goes on.
- Template: CI now takes the newest Node 24 (`check-latest: true` in `.github/workflows/ci.yml`), because the copy a
  runner already has can be older than that.
- Template: `protocol/src/wire.test.ts` now also round-trips the whole response of every RPC `protocol/src/index.ts`
  exports, its exit: the success, the RPC's errors, its middleware's errors and the defects, as the one Schema the
  server encodes and the client decodes, under the RPC's own parse options. It finds the RPCs at run time, so a new one
  is covered with no list to edit. An RPC's new tests are:
  - `<rpc>.exit`: the whole response;
  - `<rpc>.exit.error`, `<rpc>.exit.streamError` and `<rpc>.exit.middleware.<key>`: each error it can carry, sent in
    that response. The key is the one the middleware's class gives `RpcMiddleware.Service`, such as `Auth`. An error
    that is a union has a test for each member instead, named by its place in the union and by its identifier, if it has
    one (a `Schema.TaggedError`'s is its tag): `<rpc>.exit.error[0] (NotFound)`, or `<rpc>.exit.error[1][0]` for a
    member of a union in that union. A union made with `{ mode: "oneOf" }` keeps one test, as a whole;
  - `<rpc>.payload under its parse options` and, for a stream's chunks, `<rpc>.success.stream under its parse options`,
    only if the RPC sets `Rpc.ParseOptions`. The tests from 0.3.9 use effect's defaults.
- **After `copier update`, `pnpm test` can go red on your own RPCs.** That is no new rule: the test shows a bug the RPC
  already has. A failing test's name says which RPC, and which part of it. Its message says what is wrong:
  - `Property falsified`, with `Failure: Error: … came back as …`: the value before those words arrives as the one after
    them. Each Schema may pass on its own, because the errors of an RPC and of its middleware are one union in the exit,
    and one can be taken for another there. Say the RPC's error is `Schema.FiniteFromString` and its middleware's is
    `Schema.String`: the middleware's `"403"` arrives as the number 403. Or say both are structs, and the middleware's
    has the fields of the RPC's and one more: the client never gets that field. Or say both are a `Schema.TaggedError`
    with the same tag. Their tests can now fail, when one class's value also decodes as the other: the middleware's then
    arrives as an instance of the RPC's class, so `catchTag` still finds it but `instanceof` doesn't. The message names
    both: `…, an instance of Expired, came back as one of another class, Refused`. Change the errors so that none can be
    taken for another, by giving each its own `_tag`, say. Fix the Schemas, not the test.
  - `Property falsified`, with `Failure: SchemaError: …`: a value fails to encode or decode, under the RPC's
    `Rpc.ParseOptions` if it has them. With `onExcessProperty: "error"`, say, an RPC refuses its own payload, or its
    client a stream's chunks, if their Schema sends a field that it doesn't declare.
  - `… can't generate values for its round trip`, or `Property exhausted`: as for a Schema in 0.3.9. The first now names
    what to annotate, such as `the error of the RPC's middleware Auth` or `member [1] of the RPC's error`. Until now, a
    middleware's error had a test only if `index.ts` exports it.
- Template: the tests of your Schemas, from 0.3.9, change in two ways:
  - A failing one prints the value and what it came back as, with the fields of an error, not `returned false`.
  - A Schema that effect validates asynchronously now passes in a union too, such as `Schema.NullOr` makes. It could
    fail with `Type guard adapter can only return false for schema issues`.
- Template: the same file has four new tests of its own, under `the wire test's calibration`, on four RPCs that only it
  has. They prove that the tests of an exit pass a sound RPC, and fail one whose error arrives as another, without one
  of its fields, or as another class. If one of them fails, an effect update changed its result: the file needs a fix,
  not your protocol.
- Template: with an older Node 24, the bug above can fail these tests for sound RPCs too. On Node 24.13.0 and 20 of
  them, 1 or 2 runs in 100 failed, and about 1 in 5 when the RPCs' Schemas had records with any string as a key. The
  message shows a key that came back as `"\\"`. The tests make no exception for it, since the server has the same bug:
  update Node.

## 0.8.0 — 2026-12-14

Since 0.7.0. No rule is new or stricter, no engine moved, and there is nothing to baseline. The version is a minor
because the `name` values in what `check --complexity` prints, and so in its JSON, change, and in 0.x a change to the
CLI is one. Without that flag, `check` runs and prints what it did before.

- Check: a function's `name` in `check --complexity` now says where the function is in its file, so that two runs can be
  compared by `file` and `name`. These functions have another name than in 0.7.0:
  - A callback, or any other function that the code doesn't name, was `<arrow>` or `<anonymous>`. It now has a path from
    the function around it, such as `decode › Effect.suspend callback`.
  - A generator had the name of the function that returns it: `const walk = () => Effect.gen(function*() { … })` gave
    two rows called `walk`. The generator's is now `walk › Effect.gen callback`.
  - A callback somewhere in the value of a variable or a property often had its name: that of
    `const path = lines.find((line) => …)?.trim()` was `path`. It now has a path, such as `decode › lines.find callback`.
    Only the first argument of the call that is the value keeps the name, as in `const decode = memo(() => …)`, and none
    does in a chain such as `const kept = xs.map(…).filter(…)`.
  - A callback passed with text, such as `Effect.catchTag("GitFailed", …)`, had the two as its name, wherever it was. In
    another function it now has a path: `decode › Effect.catchTag("GitFailed") callback`. Tests keep their names, except
    inside a callback that isn't passed with text itself, such as that of `rows.forEach(…)`: there they have a path too.
  - The callback of a suite such as `describe.each(rows)("adds", …)` or `layer(Live)("adds", …)`, and of a test such as
    `it.each(rows)("adds", …)`, was `<arrow>`. It is now `describe.each()("adds")`, `layer()("adds")` or
    `it.each()("adds")`.
  - A method, or any other function in a class or an object, now has that in front: `total` is `Invoice.total`. When the
    class or the object has no name, it has a path: `onSome` is `decode › <object>.onSome`.

  Nearly every other name is the same. One that comes from a numeric or a computed key is now as the code has it:
  `0x10`, where it was `16`. A key that isn't an identifier is cut after 40 characters, as a title is, and a whole name
  at 300.
- **If a script reads `name`**, expect the new values, and compare only lists that the same version made: between one
  from 0.7.0 and one from 0.8.0, the functions above show as gone and as new.
- Check: some rows still share a name, such as those of two `xs.map(…)` callbacks in one function. In this package that
  is fewer than 1 row in 20, where it was more than half.
- Check: when oxlint's run fails, or gives a function no name, the row has fallow's name, as in 0.7.0.
- Docs: `docs/complexity.md` has the rules for names, and how to compare two runs by them.

## 0.7.0 — 2026-12-14

Since 0.6.0. No rule is new, no engine moved, and there is nothing to baseline. `standard:unreadable-workspace` is
stricter in one case, so the version is a minor: it refuses a `pnpm-workspace.yaml` longer than 1 000 000 characters,
which 0.6.0 read and pnpm reads. That is far more than a project writes. If `check` refuses yours, shorten it to
1 000 000 characters at most.

- Check: a `pnpm-workspace.yaml` full of YAML errors no longer takes gigabytes of memory or crashes `check`. The parser
  makes an error for each thing wrong in the file, up to one for every character, and each carried a stack trace that
  nothing reads. Now none does: 1 MB of `]` takes about 500 MB of memory and 2 s of CPU, where it took 1.4 GB and over
  5 s. 1.75 MB of it ran Node out of memory, and is now past the limit, so it is refused before it is parsed.
- Check: nor does one full of lists that are never closed. The parser keeps 1 KB or more for each, to the end of the
  file: in 0.6.0, 1 MB of `[` took 1 GB of memory, and 1 MB of keys that each open 1 000 ran Node out of memory in its
  default heap of 2.2 GB. Now a file with more than 1 000 flow lists and mappings (`[…]` and `{…}`) open at once is
  refused before it is parsed, as nested too deep, at the line of the bracket too many. `check` couldn't read a valid
  file that deep before either: its parser runs out of stack at about 800.
- Check: the same goes for the base ref's `pnpm-workspace.yaml`, which `--fail-on-baseline-growth` can read. When that
  one is past either limit, the growth check does what it does for any it can't read: no rule counts as new, every count
  that rose is an error, and one `standard:baseline-growth` warning says so.
- Check: the fix for a file nested too deep gives both causes: more than 1 000 flow lists and mappings open at once, or
  no stack left. In 0.6.0 there was only the second. Nothing else `check` reports about a file within both limits has
  changed.
- Docs: the rule's doc gives both limits, and what reading a file costs at most: about 5 s of CPU and 950 MB of memory.

## 0.6.0 — 2026-12-14

Since 0.5.0. One rule is removed: `fallow:high-cyclomatic-complexity`. No rule is new or stricter and no engine moved,
so there is nothing to baseline. The version is a minor: what `check --complexity` prints changes, and in 0.x a change
to the CLI is one, as 0.4.0's was. Without that flag, `check` runs and prints what it did before, less the removed rule
and with three messages changed, all about a baselined rule that the installed standard doesn't have (below).

- Removed: `fallow:high-cyclomatic-complexity`, fallow's limit of 20. oxlint's `complexity`, at 12, is now the only
  limit on cyclomatic complexity. A function over 20 was nearly always reported by both; now oxlint's finding is the
  only one.
- **What that loses:**
  - A function whose `oxlint:eslint/complexity` finding is in the baseline can now grow past 20 with no new finding,
    where fallow's rule used to report it. The baseline counts findings, not how far each is over its limit, so every
    other baselined rule already works this way. `check --complexity` still shows the function's number.
  - A function with a class inside it can now be over fallow's 20 with no finding at all: fallow counts the class's
    field initialisers and static blocks toward the function, while oxlint measures each of them on its own. Each one
    is still held to 12.
  - A component's template has no limit on cyclomatic complexity any more: the markup of a `.vue` or `.svelte` file, and
    likewise of an `.astro` file or an Angular component. fallow measures it as a unit of its own, `<template>`, and
    oxlint doesn't measure it at all. So a long `&&` chain in a `v-if` gives no finding, because it adds little to the
    template's cognitive complexity, which fallow still limits.
- **If `.standard/baseline.json` counts the removed rule**, delete its entries by hand, under `counts` and `adrs`, and
  its ADR file if nothing else cites it: `--save-baseline --rule` refuses the rule's id. Left in, the entries do no
  harm: a full `check` notes after its summary that the rule isn't in this version of the standard, and the growth check
  passes. Don't run a full `check --save-baseline` to drop them. It also baselines every other finding of the run, and
  the growth check fails on those.
- Check: `cyclomatic` in `check --complexity` is now oxlint's count, the one the limit is about, and no longer fallow's.
  It is 1 to 4 higher than in 0.5.0's report for 2–3% of functions, because oxlint also counts default values and each
  `?.`. So don't compare a report from 0.5.0 with one from 0.6.0.
- Check: each function in that list has two new numbers, as advice with no limit:
  - `npath` (NPath), how many ways there are through it from start to end. Statements in a row multiply; the branches
    of an `if`, a `switch`, a loop or a `try` add up; each `&&`, `||`, `??` and `?:` adds 1 to its statement, and `?.`
    adds nothing. It stops at 1 000 000 000, which means at least that many. It comes from a new rule in the package's
    oxlint plugin, `standard/npath`, which the preset leaves out.
  - `fileFanIn`, how many files import the function's file, tests and type-only imports included, as fallow counts them.
- Check: **a script that reads the JSON must accept `null`** for `cyclomatic`, `npath` and `fileFanIn`: the engine gave
  no number. The JSON also has `unmatched`, how many functions only one engine has or have no `npath`. If oxlint's part
  can't be read, the list is still there, `unmatched` is `null` too, and `oxlintUnavailable` gives the reason, as stderr
  does. None of this changes the exit code.
- Changed messages, for a baselined rule that isn't in the installed version of the standard (for every other rule they
  are as they were). Each now says so, and what to do: if a newer standard saved the baseline, run `pnpm install`;
  otherwise delete the rule's `counts` and `adrs` entries, and its ADR file if nothing else cites it.
  - `standard:baseline-unexplained`, reported only when the rule's ADR isn't recorded or is gone, used to give a
    `--save-baseline --rule` command that `check` refuses.
  - The note after the summary, which comes with or without an ADR, used to say to run `check --save-baseline`.
  - The refusal of `--save-baseline --rule` used to say that no rule has that id, as it still does for a typo. For
    `fallow:high-cyclomatic-complexity` it also says that 0.6.0 removed the rule.
- Docs: `docs/complexity.md` defines `npath` and explains the new fields. The size-limits ADR says why cyclomatic
  complexity has one limit.

## 0.5.0 — 2026-12-14

Since 0.4.2. No rule is new, no engine moved, and there is nothing to baseline; `standard:unreadable-workspace` is
stricter at the depth limit, so the version is a minor. Findings change only there: a `pnpm-workspace.yaml` nested
several hundred levels deep (about 750 or more, depending on its shape) may now be refused where 0.4.2 accepted it. On
Node 24 the deepest lists accepted go from 792 levels to 759 written as `[[…]]`, and from 936 to 898 written as blocks
(`- - a`). 0.4.2 read some such files only partly, and silently: it checked their overrides but dropped their
`packages:`, so it could report a workspace package's config file as `standard:unmapped-file`. Now the package roots and
the overrides come from one read, so they always agree. If `check` refuses your file, nest a few hundred levels at most.

- Check: `check` parses the root `pnpm-workspace.yaml` once per run, not twice. That saves one parse: a millisecond or
  less on an ordinary file, and on a 1 MB one from about a third of a second (22 000 globs and 22 000 overrides) to more
  than 1.5 s (a flow list of short values).

## 0.4.2 — 2026-12-13

Since 0.4.1. No rule is new and no engine moved. `standard:unreadable-workspace` refuses two kinds of
`pnpm-workspace.yaml` that 0.4.1 read, both far past what a project writes: ordered maps (`!!omap` and `!!pairs`) with
more than 10 000 entries in total, and merge keys that bring in more than 1 000 000 keys. The version is a patch: every
other file is read or refused as before, only faster. There is nothing to baseline. If `check` reports the first, write
the ordered maps as plain mappings; if it reports the second, merge smaller mappings, or merge them in fewer places.

- Check: reading `pnpm-workspace.yaml` takes time in proportion to its size, whatever its shape. Two shapes took seconds
  a read: one mapping with tens of thousands of keys (about 7 s for 40 000, in the `yaml` package's check for keys
  written twice), and an anchor used again inside its own node hundreds of levels deep, with thousands of aliases to it
  (about 1.3 s for a 43 KB file). `check` now finds keys written twice itself, in one pass, and walks out of each reused
  anchor once. A 1 MB file of dense YAML still takes about 1 to 1.5 s a read, the parser's own time.
- The packages and overrides read are the same. Besides the two limits, what `check` reports for a file it refuses
  differs in three cases:
  - a file with both a key written twice and another YAML error, or with two keys written twice, can have the other one
    named: `check` names the one that comes first in the file;
  - a key written twice inside an item of an ordered map is reported as `Each pair must have its own sequence
    indicator`, not `Map keys must be unique`;
  - a file nested too deep for `check` to read is always a finding, where it could have stopped `check` with an error,
    and says `it is nested too deep to read`, not `Maximum call stack size exceeded`.
- A file past one of the two limits gets its own fix, which says that pnpm reads it and what to change; the fix for more
  than 10 000 alias resolutions now says that pnpm reads the file too. The fix for a file nested too deep says that
  `check` ran out of stack and how deep to nest, where 0.4.1 said the YAML wasn't valid.
- Docs: the rule's doc lists the limits, what each counts, and what the depth `check` reads depends on.

## 0.4.1 — 2026-12-13

Since 0.4.0. No rule is new and no engine moved. `standard:baseline-growth` changes in one case: when the base ref
overrides `@standard/rules`, or declares it twice. If that doesn't say which version pnpm installs, no rule counts as
new, which is stricter. An override 0.4.0 ignored (one keyed `<root package>>@standard/rules`, say) can now give the
base's version: fewer rules count as new if it is later than the one 0.4.0 read, which is stricter, and more if it is
older. It is no new finding in a project's code, so the version is a patch, as 0.3.8 was when it did the same for a
`pnpm-workspace.yaml` that can't be read. There is nothing to baseline.

- Check: the growth check reads the standard's version at the base ref through the overrides pnpm 10.32.1 applies there,
  and only when they agree. Before, it took the first override whose selector matched, where pnpm can install another:
  with `"@standard/rules@^0.4": "-"` before `"@standard/rules@0.4.0": "0.4.0"`, pnpm 10.32.1 happened to install 0.4.0
  (`check` doesn't rely on that order), but `check` read no standard, counted every rule as new and reported no growth.
  Now, when the overrides that apply disagree, remove the standard (`-`), take their spec from another package
  (`$<other>`) or a catalog (`catalog:`), or have a selector `check` can't match, or when `package.json` declares the
  standard in two fields with different specs (a `peerDependencies` range is one of them only when an override may make
  pnpm install from it), `check` goes by the installed version. Every count that rose is then an error, and one
  `standard:baseline-growth` warning names the overrides or declarations and says how to settle them. If that reports
  the counts of a rule an upgrade adds, settle the base in its own PR first. The rule's doc lists the five reasons.

## 0.4.0 — 2026-12-12

Since 0.3.9. One CLI flag is new: `--complexity`. No rule is new or stricter and no engine moved, so there is nothing
to baseline. The version is a minor: in 0.x a change to the CLI is one, as 0.3.0's was. Projects get the new line in
`AGENTS.md` with `copier update`, then `pnpm install` (commit the updated `pnpm-lock.yaml`) and `pnpm check`.

- Check: `check --complexity` also lists every function's complexity, worst first: cognitive and cyclomatic
  complexity, nesting, lines and parameters, as fallow measures them. Human output shows the 10 worst after the
  summary, and `--format json` has every function under `complexity`. With `--affected`, the list holds only the
  functions in the changed files. It is advice: never a finding, never baselined, and it never changes the exit code.
  If the list can't be read, stderr says why and the JSON has `complexityUnavailable` in place of `complexity`. Without
  the flag, `check` prints what it did before. `docs/complexity.md` explains the fields and how to compare two runs.
- Template: `AGENTS.md` tells agents to run `check --complexity --affected` on their change, as advice on where to
  simplify.

## 0.3.9 — 2026-12-12

Since 0.3.8. No rule is new or stricter and no engine moved. The version is a patch: template tests only. Projects
get it with `copier update`, then `pnpm install` (commit the updated `pnpm-lock.yaml`), `pnpm check` and `pnpm test`.

- Template: a new test, `protocol/src/wire.test.ts`, round-trips generated values of every Schema
  `protocol/src/index.ts` exports, and of the payload, success and error of every RPC it exports, through the JSON
  wire the apps use. It finds them at run time, so a new one is covered with no list to edit.
  `protocol/src/hello.test.ts` is unchanged.
- **After `copier update`, `pnpm test` can go red on your own protocol Schemas.** Each failing test,
  `<name> round-trips over the wire`, names its Schema, and its message says which fix it needs:
  - `<name> can't generate values for its round trip`: effect can't generate values for the Schema (a
    `Schema.declare` with no annotation, say). Add a `toCodecArbitrary` annotation to it.
  - `Property exhausted`: a check on the Schema rejects most of the values effect generates. Add an
    `arbitraryConstraint` annotation to the filter, use a pattern effect can generate from, or loosen the check.
  - `Property falsified`: the Schema really doesn't round-trip over JSON. The value under `Shrunk input` failed to
    encode or decode, or came back different. Fix the Schema, not the test.

## 0.3.8 — 2026-12-11

Since 0.3.7. One rule is new: `standard:unreadable-workspace`. Its error fires on files pnpm refuses, past 10 000
alias resolutions, and on a few shapes check refuses though pnpm reads them: a list or mapping as a top-level key
(0.3.7 refused these too), an alias to an ordered map's item (`!!omap`), and, which YAML doesn't allow, a flow list
indented with tabs or not at all and a `#` comment with no space before it (0.3.7 passed some of these). The warning
fails nothing. `standard:baseline-growth` changes in two cases. When the base's `pnpm-workspace.yaml` can't be read, no
rule counts as new, which is stricter. An override of the standard there that 0.3.7 missed (a flow-style one, say) now
gives the base's version: fewer rules count as new if it is later than the one `package.json` declares, which is
stricter, and more if it is older. So the version is a patch, as 0.3.1 was with `standard:worktree-import`. No other
rule is stricter and no engine moved. One dependency is new: `yaml` (2.9.1, no dependencies of its own).

- Check: `check` reads the root `pnpm-workspace.yaml` with the `yaml` package instead of two line readers. A
  `packages:` flow list over several lines, a comment inside a flow list, flow-style `overrides`, anchors, aliases and
  merge keys are read as pnpm reads them. Before, they gave a false `standard:unpinned-dependency` on the file, a
  false `standard:unmapped-file` on each workspace package's `*.config.*`, or both. A `packages:` with no value,
  `null` or `""` is read as absent, as pnpm reads it, and so is an `overrides:` with one of those, `false`, `0` or
  `.nan`.
- Check: the growth check takes the standard's version at the base ref from an override in the base's
  `pnpm-workspace.yaml`, if there is one. When that file can't be read, it now goes by the installed version, so no
  rule counts as new and every count that rose is an error, and one `standard:baseline-growth` warning says so. If that
  reports the counts of a rule an upgrade adds, repair the base's file in its own PR first. Before, it left out an
  override it couldn't read and went by the version `package.json` declares, so a rule could count as new that wasn't,
  or the other way round.
- New `standard:unreadable-workspace` (error, can't be baselined): a `pnpm-workspace.yaml` that isn't valid YAML,
  isn't one mapping, writes a key twice, or whose `packages:` isn't a list of globs. Before, a `packages:` check
  couldn't read exempted no package root, with nothing naming the file. Fix steps: after upgrading, run `pnpm check`;
  for each finding, do what its fix says (the rule's doc lists one per reason): most often, make the file one mapping
  with `packages:` a list of glob strings (`packages: [apps/*]`), as pnpm requires.
- The same rule, as a warning, names a `packages:` glob check can't match (it reads `*`, `?`, `**`, `{a,b}` and a
  leading `!`). The glob still exempts no package root, as before.
- Changed message: `standard:unmapped-file`'s fix says what to look for when a tool config is already at a package's
  root: no `packages:` glob for that package, or one check can't match (`--warnings` names it).

## 0.3.7 — 2026-12-11

Since 0.3.6. No check rule is new or stricter and no engine moved. The guard is stricter: `.github/**` is owned
config. The version is a patch: the guard isn't a check rule (nothing to baseline, no `since`), and `pnpm check`
and CI are unaffected; only a session's edits under `.github/` change. Projects get it with `copier update`, which
moves the `@standard/rules` pin (the guard) and updates `AGENTS.md`, then `pnpm install` (commit the updated
`pnpm-lock.yaml`) and `pnpm check`.

- Guard: everything under the root's `.github/` is config, like `package.json`: the CI workflows, `CODEOWNERS`,
  `dependabot.yml`, `.github/workflows/test/**` and `.github/fixtures/**` (no longer free to create as tests), and
  anything else there, committed action bundles (`.github/actions/*/dist/**`) included. A session edits them only
  when its Owns lists them; with no Owns, Claude Code asks the person first, and a shell write to one fails Stop.
  Before, most of these paths were free, so a session with no Owns could weaken the CI that judges its own change
  (drop `--frozen-lockfile`, append `|| true` to `pnpm check`) unasked. `.github/` folders below the root, and a
  `CODEOWNERS` at the root or in `docs/`, are not included.
- Codex: Codex can't ask, so a Codex session with no Owns is blocked on `.github/**`: make the change in Claude
  Code, which asks you first, make it yourself, or give the slice Owns for it.
- Docs: the guards ADR, `README.md` and `AGENTS.md` list `.github/` under config.

## 0.3.6 — 2026-12-10

Since 0.3.5. No rule is new or stricter and no engine moved. The version is a patch: template tests only. Projects
get it with `copier update`, then `pnpm install` (commit the updated `pnpm-lock.yaml`) and `pnpm check`.

- Template: the template's socket tests (`apps/*/src/platform/platform.test.ts`) skip when
  `CODEX_SANDBOX_NETWORK_DISABLED=1`, as Codex's sandbox sets it, so a Codex session's `pnpm test` passes in the
  sandbox with them skipped; everywhere else they run. Projects get it with `copier update`.

## 0.3.5 — 2026-12-10

Since 0.3.4. No rule is new or stricter and no engine moved. The version is a patch: the guard stops taking a Codex
session's root from `CLAUDE_PROJECT_DIR`. Projects get it with `copier update`, then `pnpm install` (commit the
updated `pnpm-lock.yaml`) and `pnpm check`.

- Guard: under `codex`, a session record made by a later event (a lazy start) and the stuck file of a stop let
  through unchecked take their root from the event's `cwd` only. `CLAUDE_PROJECT_DIR` is Claude Code's, but a Codex
  process can inherit one (started under Claude Code, say): the guard then judged Codex's edits against that
  folder's repository, and outside any git repository allowed an edit it should block ("run git init"). Claude's
  rule is unchanged: `CLAUDE_PROJECT_DIR`, else the event's `cwd`.
- Upgrading: start a fresh Codex session after upgrading. A session record keeps its root, so a Codex session that
  0.3.4 rooted at an inherited `CLAUDE_PROJECT_DIR` keeps that wrong root if it resumes under the same session ID.

## 0.3.4 — 2026-12-09

Since 0.3.3. No rule is new or stricter and no engine moved. The version is a patch: the template's CI stops
warning on every run. Projects get it with `copier update`, then `pnpm install` (commit the updated
`pnpm-lock.yaml`) and `pnpm check`.

- Template CI: the `template` job's `astral-sh/setup-uv` step sets `enable-cache: false`. A project has no Python
  files to key the cache on, so setup-uv warned "No file matched … The cache will never get invalidated" on every
  run. Now the job's only warnings are its own: a newer template release, or a template it couldn't check.
- This repo's `real` job does the same.

## 0.3.3 — 2026-12-07

Since 0.3.2. No rule is new or stricter and no engine moved. The version is a patch: CI for this repo and for
projects, and projects install over HTTPS.

- Template CI: a project made from this release has `.github/workflows/ci.yml`. On every pull request and every push
  to `main` (read-only) its `verify` job runs `pnpm install --frozen-lockfile`, `pnpm check`, `pnpm test` and
  `pnpm build`. Actions sets `CI`, so `check` fails on baseline growth: against `main` in a pull request, against the
  previous tip on a push. Its `template` job runs `copier check-update` and warns, without failing, when the template
  has a newer release, or when it can't check (copier's `fatal:` line says why). A weekly run (Mondays, 06:00 UTC)
  fails that job in both cases instead, and GitHub emails whoever last changed the workflow's schedule, usually
  whoever ran `copier copy` or `copier update`. `pnpm` comes from the project's new `packageManager` field
  (`pnpm@10.32.1`). The README's create command runs `git init -b main`. GitHub disables scheduled workflows in a
  public repository after 60 days with no activity; the template's README says so. Every action is pinned to a
  commit SHA.
- This repo runs `pnpm check`, `pnpm test` and `pnpm test:real` on GitHub Actions. `test:real` now builds
  `packages/rules/dist` once per run (a vitest `globalSetup`), not once per test file, and the two `HOST=::1` tests
  skip, saying why, where there's no IPv6 loopback.
- HTTPS: the repo is public, so `standard_source` now defaults to `git+https://github.com/rileylum/standard.git`, and
  the README creates projects with `copier copy https://github.com/rileylum/standard.git`. Neither needs a key or a
  token, in CI or anywhere else. `check`'s pin rules already accept `git+https`.

Upgrading: a project made before 0.3.3 records the `git+ssh://` URL as its template source and as its
`@standard/rules` source, which CI can't reach without a key. A person (not an agent: the guard blocks agents from
`.copier-answers.yml`) switches it in three steps, none of which needs an SSH key, and a project on `master` takes
a fourth:

1. Edit `_src_path` in `.copier-answers.yml` to `https://github.com/rileylum/standard.git` by hand, and commit it
   (`copier update` wants a clean tree). Copier can't change it, and until it changes the `template` job can't
   check the template: it warns on pushes and pull requests and fails the weekly run.
2. Run
   `uvx --from copier==9.19.1 copier update -d standard_source=git+https://github.com/rileylum/standard.git`. It
   reads the template over HTTPS, brings in the CI workflow and moves the `@standard/rules` pin to the HTTPS URL.
3. Run `pnpm install` and commit the updated `pnpm-lock.yaml` with the rest, or CI's first
   `pnpm install --frozen-lockfile` fails.
4. On `master` only (a project made with a plain `git init`, where git's default branch is `master`): run
   `git branch -m master main`, push `main`, and make it the repository's default branch on GitHub. The workflow
   runs on pushes to `main`, and `check` measures baseline growth against `main`: on `master`, a push starts no run
   and every pull request's `check` stops with exit 2.

## 0.3.2 — 2026-12-07

Since 0.3.1. No rule is new or stricter and no engine moved. The version is a patch: a stop the guard can't check
is no longer blocked forever. The template's Stop commands change; projects get them with `copier update`.

- A stop that can't be checked is let through with a warning when the stop before it was blocked (at most one
  block). Before, it was blocked on every round: a fresh `codex --worktree` with no `node_modules` went 265 Stop rounds in ten minutes, and Claude Code
  outside a git repository looped the same way. Both harnesses mark a stop that follows a blocked one with
  `stop_hook_active: true`; on that stop:
  - the guard turns a failure while handling it (outside a git repository, a git or file error, a defect) into exit
    0 with a `systemMessage`: "guard failed: …. This stop was let through unchecked (see <stuck file>)." and what
    to run. A Stop
    payload it can't read still blocks every time.
  - the template's Stop commands, when the guard can't run, exit 0 with "guard unavailable (exit N): this stop was
    let through unchecked (see <stuck file>). Run pnpm install, then pnpm check and pnpm test." The first stop's
    message now ends
    "run pnpm install, then stop again". Codex's Stop command does the same outside a git repository. The commands
    keep the payload (`p=$(cat)`) and read the flag with `grep`, so this works with no node.
  - each stop let through this way is written to the stuck file (`STANDARD_STUCK`, else `stuck.md` in the root),
    or added to one that exists, so a driver that reads it sees the unchecked stop. If the file can't be written,
    the stop still goes through and the warning says so. The guard writes it under the session record's root when
    the record loads. The Stop commands, like the guard, don't write through a symbolic link, count a blank
    `STANDARD_STUCK` as unset, and escape the path in the warning's JSON.
  - a stuck file holding only such reports isn't the agent giving up: once the guard works again, the next failing
    stop is blocked at round 1 as usual. A report plus anything the session wrote still is.
- Edits, session starts and Claude Code's after-edit hook still fail closed, as before.
- Docs: the guards ADR's fail-closed bullet names the exception and its cost; the README and the template's
  `AGENTS.md` say an edit is blocked, and a stop is let through when the stop before it was blocked.

Upgrading: update `@standard/rules`, then run `copier update` (or copy the Stop command from the template's
`.claude/settings.json` and `.codex/hooks.json`).

## 0.3.1 — 2026-12-06

Since 0.3.0. One rule is new: `standard:worktree-import`, an error. No rule is stricter and no engine moved;
nothing in a project's hook commands, events or settings changes. The version is a patch: the guard and `check` now
handle git worktrees inside the project, which 0.3.0 listed as a known limit, and the new rule fires only on an
import from the project's code into such a worktree.

Upgrading: update `@standard/rules`, then copy the template's root `vitest.config.ts` and its `.gitignore` line
`.claude/worktrees/` into the project. Without them `check` and the guard still leave worktrees out, but
`pnpm test` runs a worktree's test files, and `git add -A` stages Claude Code's worktrees as embedded repositories.

Rules and the package:

- New `standard:worktree-import` (error, can't be baselined): with worktrees under the root, `check` asks
  TypeScript which files the project's program reaches (`tsc --listFilesOnly --explainFiles`, no type-check) and
  reports each project file that brings in a file inside a worktree, by an import or a reference. `check` leaves a
  worktree out, so code the project ran from one would go unlinted and outside the map; with an Owns list, the guard
  lets a session write a worktree's owned folders. TypeScript reads `.claude/worktrees/` though `.gitignore` hides
  it. Fix steps: import the project's own copy instead; to use what a worktree holds, merge, cherry-pick or copy it
  into the project first.
- `check` leaves every linked git worktree of the project's repository under the project's root out: of its own
  file list (so `standard:unmapped-file`, `standard:unsupported-file`, package roots, missing modules and the
  `standard:inline-suppression` scan don't see them, and `--affected` drops changed and deleted files in them), of
  oxlint (one `--ignore-pattern <worktree>/**` each, glob syntax in the folder's name, `\` included, escaped) and of
  both fallow configs (`ignorePatterns`). Under `check --root` at a package folder, only worktrees under that folder
  count. A folder registered as a worktree that holds a path the project tracks isn't treated as one: `check` stops
  on it (exit 2), naming the folder and how to undo it, and the guard judges edits there as the project's.
  Independent nested repositories, submodules and worktrees outside the root are unchanged. Run-proven before the fix: a rendered 0.3.0 project with
  worktrees at `wt/` and `.claude/worktrees/agent-x` went from 0 to 1255 errors.
- The guard judges an edit inside such a worktree as if the worktree were the project: the same classes and Owns
  globs, by the path relative to the worktree, with the worktree named in each ask and block
  (`.claude/worktrees/agent-x: tsconfig.json (Config): …`). So a Claude Code subagent with `isolation: worktree`
  edits its source freely, and gets the ask or block the main session would get for config, tests, ADRs, the map
  and the baseline. Before, every edit it made was Guard wiring (`.claude/`): asked about with no Owns, blocked
  with one. Each worktree's start is recorded the first time an edit lands in it, in its own record beside the
  session's, with every file in a class the person approves, and the map, taken as the project had it when the
  session started, not from the worktree's files or its HEAD: one that differs there (a shell change, a commit in the
  worktree, a worktree made at an older commit, a file deleted) is blocked as changed since the session started, as
  in the root, so an approval in a worktree approves only the diff the person is shown.
- Stop on the root leaves worktrees out of its snapshot, so the main session no longer fails a stop because a
  subagent made a worktree, and accepts a protected file whose exact content the person approved in any of the
  session's worktrees. There is no subagent Stop hook: a worktree's work is judged when a merge, cherry-pick or copy
  brings it into the project.
- New `@standard/rules/vitest/index.js`: `worktreeExcludes(root)` returns a vitest exclude glob for each worktree
  under `root`, read from git's own records with `node:fs`; a record whose worktree's `.git` file doesn't point back
  to it (git calls it prunable) is left out.
- Docs: the guards ADR says how worktrees are judged and what stays out of scope (worktrees outside the project,
  shell edits in an independent nested repository, a worktree inside a folder `tsconfig.json` includes, and
  `codex --worktree`, which runs outside the project and is guarded there like any checkout).

The project template:

- New root `vitest.config.ts`: Vitest's default excludes plus `worktreeExcludes(import.meta.dirname)`.
- `.gitignore` gains `.claude/worktrees/`.
- `pnpm test:real` in this repo renders a project with worktrees at `wt/` and `.claude/worktrees/agent-x` and shows
  `pnpm check` and `pnpm test` unchanged, `worktreeExcludes` agreeing with git, a recorded subagent edit let through
  and a config edit blocked naming the worktree, Stop skipping the check when only worktrees changed, edits blocked
  in a worktree whose package.json a commit there or an older commit weakened, and Stop failing when the project's
  code imports a worktree's file.

## 0.3.0 — 2026-12-04

Since 0.2.0. One rule is new: `standard:baseline-unexplained`, a warning. No rule is stricter and no engine moved.
The version is minor for the new rule and for something new: guards that stop an agent from loosening the
standard to get a green build, wired into the project template for Claude Code and Codex.

One CLI change needs action: `check --save-baseline --rule <id>` now needs `--adr <path>`, the ADR that says why
the rule's findings are tolerated. Scripts that run it without `--adr` stop with exit 2 until they name one.

`standard:baseline-unexplained` can't be baselined, but it's a warning, so it doesn't fail `check`. After upgrading,
for each rule it names: write the ADR, then run `check --save-baseline --rule <id> --adr docs/adr/<name>.md`.

Rules and the package:

- `standard:baseline-unexplained` (new, warning): one finding on `.standard/baseline.json` per rule that has counts
  in the baseline but no ADR, or whose ADR isn't in the project. Its fix is the command above.
- The baseline file gains an optional `adrs` (rule id → ADR path, relative to the project root). A baseline without
  it still reads as before. `--save-baseline --rule <id> --adr <path>` records the link; the path has to name a file
  inside the root (its real path too), with any name or extension. `--save-baseline` without `--rule` keeps the
  ADRs of the rules that remain and drops the rest.
- Changed CLI: `--save-baseline --rule <id>` without `--adr` is refused (exit 2, the message says what to write), and
  so is an `--adr` that names no file in the project; both stop before any engine runs. `--adr` without
  `--save-baseline --rule` is a usage error.
- Changed messages and docs: every place that teaches `--save-baseline --rule <id>` (each rule doc's
  "Baselinable" line, `standard:inline-suppression`'s fix, the ADRs) now gives `--adr docs/adr/<name>.md` with it.
- The guard (new): `node node_modules/@standard/rules/dist/guard/main.js <claude|codex> <event>`, where event is
  `session-start`, `pre-edit`, `post-edit` (Claude Code only) or `stop`. It reads the harness's hook payload on
  stdin. At an edit, it blocks changes to protected files with a message that says what to do instead: generated
  files (`.standard/fallow*.json`, `pnpm-lock.yaml`, `dist/`, `*.tsbuildinfo`, `node_modules/`,
  `.copier-answers.yml`), the baseline and git's own files (`.git/`) are never edited by hand; `standard.json` may
  always be narrowed from the session start's map, and widened only when owned; config (`package.json`,
  `pnpm-workspace.yaml`, `tsconfig*.json`, `*.config.{ts,mts,cts,js,mjs,cjs}`, `.npmrc`, `.pnpmfile.cjs`, and
  `.gitignore` and `.ignore` in any folder), the guard's own wiring (`.claude/`, `.codex/`, `AGENTS.md`,
  `CLAUDE.md`), tests (`*.{test,spec}.*` for every extension Vitest runs, and `__snapshots__/`, `testing/`,
  `fixtures/` and `test/` folders at any depth) and ADRs only when owned, though a test or ADR absent at the
  session's start may always be created. With an Owns list, the harnesses' own settings (`~/.claude/settings*.json`,
  and `config.toml` and the hooks in `~/.codex/`) are blocked too. With no Owns list, Claude Code asks the person
  (and refuses in its bypassPermissions mode, which can't ask), and Codex refuses, saying to make the change
  yourself or in Claude Code. A protected file changed since the start without approval is refused rather than
  asked about, so approving an edit can't approve that change too. An edit the guard can't read is refused: a Codex
  patch it can't parse, or a Claude Code edit tool whose input doesn't decode (MultiEdit included).
- The session's git root is pinned when it starts: its record is keyed by the session id, and every later hook
  judges paths, compares and runs the check at that root, whatever working folder its payload names (a `git init`
  in a subfolder and a `cd` into it change nothing). A record a later hook makes takes its root from
  `CLAUDE_PROJECT_DIR` in Claude Code, else from that hook's working folder.
- At Stop, the guard compares every file git sees (and the ignore files git hides, a `.gitignore` that ignores
  itself included), and git's index and HEAD, with the session's start, so a change made by any route (a shell
  command, or a copy staged or committed and then put back) is caught. It fails the stop on a protected change that
  wasn't allowed or approved, on a widened map, and on any baseline count that grew, in the working tree, the
  index or a new commit, Owns or not, saying how to put each file back and telling the agent to leave a change the
  person made and tell them. Only then does it run the check, so a changed script never runs before the Block. A
  failing stop, a check that can't start or a git error while comparing included, is blocked up to 3 times in a
  row ("round n of 3"); the 4th writes `stuck.md` with the reason and lets the session end. A stuck file the agent
  writes ends the turn too; one left from before the session doesn't. Every stop let through with the work still
  failing shows the person a message (the hook's `systemMessage`; `codex exec` doesn't print it). A turn that
  changed nothing since the start or the last pass runs no check, but a session whose start the guard didn't see
  runs it at its first stop.
- The guard's environment, for callers that drive a session: `STANDARD_OWNS` (absolute path to a file of Owns
  globs, one per line, relative to the git root; read once at session start; the file itself can't be edited;
  unset means an interactive session), `STANDARD_CHECK` (the shell command whose exit 0 means done; default
  `pnpm check && pnpm test`), `STANDARD_STUCK` (where the stuck file goes; default `<root>/stuck.md`) and
  `STANDARD_STOP_ROUNDS` (failing stops blocked before giving up; default 3). Owns globs keep `*` inside one folder;
  `**` crosses folders. Session records live in a folder of the user's own, mode 0700:
  `$XDG_RUNTIME_DIR/standard-guard`, else `standard-guard-<uid>` in the temporary folder.
- The guard fails closed: a bug in it blocks, with "guard failed: …"; outside a git repository it says to run
  `git init`.

The project template:

- New `.claude/settings.json` and `.codex/hooks.json` run the guard on session start, on every edit and at Stop.
  Each command wraps the guard so that anything but its own exit 0 or 2 (a missing `node_modules`, a crash)
  blocks with "guard unavailable: run pnpm install".
- `stuck.md` is git-ignored.
- `AGENTS.md` gains a "Guards" section: what's protected and why, that interactive sessions ask before config and
  test edits, Codex's one-time step (trust the project, then review the hooks with `/hooks`), that baseline
  entries after a standard upgrade are written by the person, with
  `pnpm exec check --save-baseline --rule <id> --adr …`, and that the person's own protected changes (a baseline
  save, `copier update`) belong between sessions.
- `pnpm test:real` in this repo runs the rendered project's committed hook commands on recorded payloads: blocks,
  asks (and the refusal when Claude Code bypasses permissions), the Stop rounds and the message when the guard
  gives up, a weakened test staged and put back, a session that moved into a repository made inside the project,
  a nested `.gitignore` that hides itself, the stuck file, a folder outside git and the fail-closed wrapper.

## 0.2.0 — 2026-12-03

Since 0.1.0. (0.1.1 was never tagged; its changes are part of this release.) One rule is stricter:
`standard:forbidden-dependency` now covers tool configs (below). No engine moved. The version is minor for the
stricter rule and for something new: a project template.

`standard:forbidden-dependency` can't be baselined. Before upgrading, fix what it now finds: a module that imports
a tool config (`*.config.*` at the project root or a workspace package's root), or a tool config that imports a
module. Move the shared code into a module, and import it from there; packages from npm stay allowed in a config.

Rules and the package:

- `standard:forbidden-dependency` is stricter: the exempt tool configs are a zone of their own that no module may
  import and that may import no module, so a config can't carry code past the map. A test that imports a config is
  refused too. Its fix says to move the code into a module, not to widen `mayUse`.
- `standard:unmapped-file` exempts more: in a pnpm workspace, a `*.config.ts` (`.mts`, `.cts`, `.js`, `.mjs`,
  `.cjs`) at the root of each workspace package (a folder with a `package.json` that a `packages:` glob of the root
  `pnpm-workspace.yaml` matches) belongs to no module, like one at the project root. So `apps/ui/vite.config.ts`
  needs no module; `apps/ui/tools/vite.config.ts` still does. `{a,b}` groups in a `packages:` glob are expanded;
  a glob with syntax check doesn't read (`[ab]`, `@(a|b)`) exempts no package root at all. Under `check --affected`,
  a change to `pnpm-workspace.yaml` checks the whole project.
- effect 4.2.0: the package itself now runs on `effect`, `@effect/platform-node` and `@effect/vitest` 4.2.0
  (which adds `effect/ui`). Consumers stay free to declare any exact 4.x `effect`; `standard:effect-version` asks
  only for an exact 4.x, as before.
- Changed message: `standard:unmapped-file`'s fix names the exemption: a tool config can move to the project root
  or a workspace package's root.
- Changed messages: `standard:effect-version`'s fix, and the hint printed for an unreadable dependency section of a
  `package.json`, give `"4.2.0"` as their example version instead of `"4.1.7"`.
- Docs: the `effect-v4-only` ADR names effect's real subpaths (`effect/http`, `effect/rpc`, `effect/ui`, …) instead
  of `effect/unstable/*`.

The project template (new):

- `copier copy` on this repo creates a pnpm workspace that passes `check` as created: `apps/server` (Node, Effect
  RPC over HTTP), `apps/ui` (Effect UI on Vite), a shared `protocol/`, a `platform/` in each app, the context map in
  `standard.json`, one example feature (`hello`) end to end, and an `AGENTS.md` that points agents at the rules,
  Effect's guide and the example. The project pins `@standard/rules` at the tag it was created from, and
  `copier update` moves the template and the pin together. See the README's "Create a project".
- The generated server is safe by default, all of it in `apps/server/src/platform/`: it serves this machine only, on
  `HOST` (default `127.0.0.1`) and `PORT`, and refuses to start unless `HOST` is `localhost`, `127.0.0.1` or `::1`
  (serving on a LAN or in a container is a project's own change); it answers 403 to a request whose `Host` isn't
  `localhost`, `127.0.0.1` or `[::1]` (any port), which stops DNS rebinding; it answers 415 to a POST, on any path,
  whose content type isn't `application/json`, which a page on another site can't send without a preflight; and it
  reads request bodies up to 1 MiB (413 above).
- The generated UI: Vite's `/rpc` proxy goes to the server's `HOST` (default `127.0.0.1`, an IPv6 one in brackets)
  and `PORT`, and Vite answers no CORS preflight, so another local page can't call the RPC through it. `hello` asks
  for a name instead of calling the server with a blank one, starts one Greet at a time, and shows only the latest
  outcome. A call no server answers (or a 502 or 504 from a proxy) fails with "Can't reach the server."; a 4xx shows
  "The server refused the request (<status>)." and a 5xx "The server failed (<status>).". While Greet runs, its
  button reads "Greeting…", the form is `aria-busy`, and the button stays focusable; the greeting and error regions
  are always on the page, so screen readers announce their changes.
- The template's `tsconfig.json` includes the tool configs (`*.config.ts`, `.mts` and `.cts` at the root and at each
  package's root), so `check` type-checks them.
- `AGENTS.md` and the project's README say to commit `pnpm-lock.yaml` after the first install; `AGENTS.md` says what
  `platform/` holds (config, network clients and servers) and that `main.ts` and `ui/shell` wire the runtime, that
  map changes are reviewed in the diff, how a second feature is wired in (merged RPC groups, a parent component or a
  second mount point, and the map edges), and that the `effect:unstableApiUsage` warnings are expected only for the
  modules its ADR lists. The project ships `docs/adr/effect-unstable-apis.md`, which records the unstable Effect
  APIs it uses. The README says to copy from a release tag only.
- `pnpm test:real` in this repo now renders the template from a tagged clone, installs it for real and runs it, so
  it needs uv and network access. It renders into `~/.cache/standard-test/` (or `$XDG_CACHE_HOME/standard-test/`, or
  `STANDARD_TEST_DIR`), not `/tmp`. It runs `check`, `test` and `build` (each run once), an RPC call, the server's
  request policy and its refusal of a non-loopback `HOST`, a browser-shaped call through Vite's proxy (also on
  `::1`, and a foreign origin's refused preflight), a type error in a tool config, and three boundary faults (a
  relative import that breaks `mayUse`, an import of the other app, and an import by package name that breaks
  `mayUse`).

## 0.1.0 — 2026-12-03

First release: `check` and `check --affected` over four engines, one finding format, one baseline.

Engines, pinned exactly in the package: typescript 7.0.2, @effect/tsgo 0.74.1, oxlint 1.95.0 (with
oxlint-tsgolint 7.0.2009, @oxlint/plugins 1.95.0 and @cloudflare/oxlint-config 0.2.0), fallow 3.52.0.
Consumers declare `typescript` 7.0.2 and an exact `effect` 4.x themselves (`standard:typescript-version`,
`standard:effect-version`).

Output: human output lists each error in full, then the warnings as one line per rule with a count and the fix;
`--warnings` lists each warning in full. `--format json` always has every finding. When the baseline allows more of
a (rule, file) pair than a run finds, a note after the summary says so (`slack` in JSON), so counts can be
tightened with `check --save-baseline`; it doesn't change the exit code.

Adopting on an existing project: write `standard.json`, run `pnpm exec check`, then either baseline every
baselinable finding at once with `pnpm exec check --save-baseline` (this counts warnings too) or rule by rule with
the commands below. Findings of the rules that can't be baselined must be fixed first.

Known limits:

- TSX and JSX aren't supported. `check` reports every `.tsx` and `.jsx` file as `standard:unsupported-file` (an
  error) rather than check it halfway.
- Solution-style TypeScript configs aren't supported. A root `tsconfig.json` with `references` and no files of its
  own would type-check nothing, so `check` stops on it (exit 2). Use one `tsconfig.json` that includes the project's
  sources.
- A committed `.eslintignore` has no effect: `check` gives oxlint the package's own, empty ignore file. fallow skips
  files that `.gitignore` and `.ignore` match, with no flag to stop it, so a committed file they match is reported as
  `standard:ignored-file` instead.

Every rule below is new in 0.1.0 (`since: 0.1.0`).

### Rules this package adds or configures

Size limits (complexity 12, max-depth 4, max-params 4, max-lines-per-function 80, max-lines 400), the platform
boundary (console, `process.env`, `Date.now`, global fetch and child processes only under `platform/`), the ban on
pre-v4 `@effect/*` packages, the barrel bans, and the vendored anti-slop rules. Each can be baselined:

- `oxlint:anti-slop-effect/no-manual-effect-error-tag`: `pnpm exec check --save-baseline --rule oxlint:anti-slop-effect/no-manual-effect-error-tag`
- `oxlint:anti-slop-effect/no-manual-tag-comparison`: `pnpm exec check --save-baseline --rule oxlint:anti-slop-effect/no-manual-tag-comparison`
- `oxlint:anti-slop-effect/no-manual-tagged-construction`: `pnpm exec check --save-baseline --rule oxlint:anti-slop-effect/no-manual-tagged-construction`
- `oxlint:anti-slop-effect/no-service-constructor-imports`: `pnpm exec check --save-baseline --rule oxlint:anti-slop-effect/no-service-constructor-imports`
- `oxlint:anti-slop-effect/prefer-effect-match`: `pnpm exec check --save-baseline --rule oxlint:anti-slop-effect/prefer-effect-match`
- `oxlint:anti-slop/no-module-mocking`: `pnpm exec check --save-baseline --rule oxlint:anti-slop/no-module-mocking`
- `oxlint:anti-slop/no-runtime-typeof`: `pnpm exec check --save-baseline --rule oxlint:anti-slop/no-runtime-typeof`
- `oxlint:anti-slop/no-shape-in-symbol-names`: `pnpm exec check --save-baseline --rule oxlint:anti-slop/no-shape-in-symbol-names`
- `oxlint:anti-slop/no-unknown-parameters`: `pnpm exec check --save-baseline --rule oxlint:anti-slop/no-unknown-parameters`
- `oxlint:anti-slop/require-safety-comment-for-type-assertion`: `pnpm exec check --save-baseline --rule oxlint:anti-slop/require-safety-comment-for-type-assertion`
- `oxlint:eslint/complexity`: `pnpm exec check --save-baseline --rule oxlint:eslint/complexity`
- `oxlint:eslint/max-depth`: `pnpm exec check --save-baseline --rule oxlint:eslint/max-depth`
- `oxlint:eslint/max-lines`: `pnpm exec check --save-baseline --rule oxlint:eslint/max-lines`
- `oxlint:eslint/max-lines-per-function`: `pnpm exec check --save-baseline --rule oxlint:eslint/max-lines-per-function`
- `oxlint:eslint/max-params`: `pnpm exec check --save-baseline --rule oxlint:eslint/max-params`
- `oxlint:eslint/no-console`: `pnpm exec check --save-baseline --rule oxlint:eslint/no-console`
- `oxlint:eslint/no-restricted-globals`: `pnpm exec check --save-baseline --rule oxlint:eslint/no-restricted-globals`
- `oxlint:eslint/no-restricted-imports`: `pnpm exec check --save-baseline --rule oxlint:eslint/no-restricted-imports`
- `oxlint:eslint/no-restricted-properties`: `pnpm exec check --save-baseline --rule oxlint:eslint/no-restricted-properties`
- `oxlint:parse-error`: `pnpm exec check --save-baseline --rule oxlint:parse-error`
- `oxlint:standard/no-export-all`: `pnpm exec check --save-baseline --rule oxlint:standard/no-export-all`
- `oxlint:standard/no-root-reexport`: `pnpm exec check --save-baseline --rule oxlint:standard/no-root-reexport`

### Effect diagnostics at warning severity

Reported by `effect-tsgo diagnostics` at @effect/tsgo 0.74.1's default severities. Warnings don't fail `check`, but
they count towards the baseline and its growth check. Each can be baselined:

- `effect:duplicatePackage`: `pnpm exec check --save-baseline --rule effect:duplicatePackage`
- `effect:effectFnIife`: `pnpm exec check --save-baseline --rule effect:effectFnIife`
- `effect:effectGenUsesAdapter`: `pnpm exec check --save-baseline --rule effect:effectGenUsesAdapter`
- `effect:effectInFailure`: `pnpm exec check --save-baseline --rule effect:effectInFailure`
- `effect:effectInVoidSuccess`: `pnpm exec check --save-baseline --rule effect:effectInVoidSuccess`
- `effect:experimentalApiUsage`: `pnpm exec check --save-baseline --rule effect:experimentalApiUsage`
- `effect:genericEffectServices`: `pnpm exec check --save-baseline --rule effect:genericEffectServices`
- `effect:globalErrorInEffectCatch`: `pnpm exec check --save-baseline --rule effect:globalErrorInEffectCatch`
- `effect:globalErrorInEffectFailure`: `pnpm exec check --save-baseline --rule effect:globalErrorInEffectFailure`
- `effect:layerMergeAllWithDependencies`: `pnpm exec check --save-baseline --rule effect:layerMergeAllWithDependencies`
- `effect:lazyPromiseInEffectSync`: `pnpm exec check --save-baseline --rule effect:lazyPromiseInEffectSync`
- `effect:multipleEffectProvide`: `pnpm exec check --save-baseline --rule effect:multipleEffectProvide`
- `effect:obsoleteMatchImport`: `pnpm exec check --save-baseline --rule effect:obsoleteMatchImport`
- `effect:obsoleteSchemaImport`: `pnpm exec check --save-baseline --rule effect:obsoleteSchemaImport`
- `effect:outdatedApi`: `pnpm exec check --save-baseline --rule effect:outdatedApi`
- `effect:promiseInEffectSuccess`: `pnpm exec check --save-baseline --rule effect:promiseInEffectSuccess`
- `effect:schemaClassObjectLiteral`: `pnpm exec check --save-baseline --rule effect:schemaClassObjectLiteral`
- `effect:scopeInLayerEffect`: `pnpm exec check --save-baseline --rule effect:scopeInLayerEffect`
- `effect:unknownInEffectCatch`: `pnpm exec check --save-baseline --rule effect:unknownInEffectCatch`
- `effect:unstableApiUsage`: `pnpm exec check --save-baseline --rule effect:unstableApiUsage`

### Rules that can't be baselined: fix before upgrading

TypeScript errors, Effect diagnostics at error severity, and the standard's own rules. The fix for each:

- `effect:classSelfMismatch`: Make the class's Self type argument the class itself, e.g. class Foo extends Context.Service<Foo, ...>.
- `effect:effectFnImplicitAny`: Annotate the parameter types of the Effect.fn callback.
- `effect:floatingEffect`: Yield it with yield*, assign it, or pass it on: an Effect that is created and dropped never runs.
- `effect:floatingEffectInVitest`: Use it.effect from @effect/vitest, or run the Effect, instead of returning it from a plain Vitest callback.
- `effect:missingEffectContext`: Provide the missing services with a layer, or declare them in the Effect's requirements type.
- `effect:missingEffectError`: Handle the missing error types, or declare them in the Effect's error type.
- `effect:missingLayerContext`: Provide the layer's missing requirements, or declare them in the Layer's type.
- `effect:missingReturnYieldStar`: Write return yield* for an Effect that never succeeds, so TypeScript knows the code after it is unreachable.
- `effect:missingStarInYieldEffectGen`: Write yield* instead of yield inside Effect.gen and Effect.fn.
- `effect:nonObjectEffectServiceType`: Make the service's type an object of methods and values, not a primitive.
- `effect:overriddenSchemaConstructor`: Remove the constructor override from the Schema class; add a static factory instead.
- `effect:schemaLiteralNonFinite`: Use a finite number in the Schema literal.
- `effect:schemaOpaqueInstanceMember`: Move the member out of the Schema.Opaque class, into a module function.
- `standard:baseline-growth`: Fix the new findings instead of baselining them, then save the baseline again so the count goes back down. Only the change that upgrades the standard past a rule's since may add that rule's counts.
- `standard:effect-version`: Declare effect at an exact 4.x version (e.g. "4.1.7"), and move any Effect 3 code to the v4 APIs.
- `standard:forbidden-dependency`: Depend on an allowed module instead; if the module really needs the other, add the edge to standard.json's mayUse, which is a reviewed change to the map.
- `standard:ignored-file`: This file is committed but an ignore file hides it from the checks; remove it from git or from the ignore file.
- `standard:inline-suppression`: Remove the comment and fix the finding it hides. If the rule is baselinable, baseline it instead (check --save-baseline --rule <id>) and record why in an ADR; if the rule is wrong for this code, change the rule in the standard.
- `standard:missing-module`: Remove the module from standard.json, or restore its folder.
- `standard:module-cycle`: Merge the modules, or move what they share into a third module both may use; use an event only to break a cycle.
- `standard:typescript-version`: Declare typescript in the root package.json's devDependencies at exactly the version @standard/rules pins (its own package.json's typescript).
- `standard:unmapped-file`: Move it into an existing module, or declare a new module for it in standard.json, which is a reviewed change to the map.
- `standard:tsconfig-drift`: Extend @standard/rules/tsconfig/base.json and don't override its strict flags or the Effect plugin; record a real exception in an ADR and the standard.
- `standard:unpinned-dependency`: Pin the dependency to the exact version you have installed (e.g. "1.2.3", no ^ or ~), or a git dependency to a v<semver> tag (#v1.2.3) or a full 40-character commit sha.
- `standard:unsupported-file`: TSX/JSX isn't supported by this version of the standard; keep UI code out of the project check runs on (e.g. a separate package with its own tooling), or wait for a release that supports it.
- `standard:untyped-file`: TypeScript doesn't check this file: widen tsconfig.json's include or remove the exclude that drops it, and for JavaScript set checkJs (or start the file with // @ts-check).
- `standard:unused-dependency`: Remove the module from the importer's mayUse in standard.json.
- `ts:type-error`: Change the code until TypeScript accepts it; don't widen types to any, cast, or suppress the error.

### Inherited oxlint rules (Cloudflare's config and the nkzw base)

Enabled by `@cloudflare/oxlint-config` 0.2.0, which the preset extends; their docs link to each rule's upstream page.
Each can be baselined with `pnpm exec check --save-baseline --rule <id>`, for these 230 ids:

<details><summary>230 inherited oxlint rules</summary>

`oxlint:@nkzw/no-instanceof`, `oxlint:@nkzw/require-use-effect-arguments`, `oxlint:eslint/array-callback-return`, `oxlint:eslint/constructor-super`, `oxlint:eslint/curly`, `oxlint:eslint/eqeqeq`, `oxlint:eslint/for-direction`, `oxlint:eslint/getter-return`, `oxlint:eslint/no-array-constructor`, `oxlint:eslint/no-async-promise-executor`, `oxlint:eslint/no-case-declarations`, `oxlint:eslint/no-class-assign`, `oxlint:eslint/no-compare-neg-zero`, `oxlint:eslint/no-cond-assign`, `oxlint:eslint/no-const-assign`, `oxlint:eslint/no-constant-binary-expression`, `oxlint:eslint/no-constant-condition`, `oxlint:eslint/no-control-regex`, `oxlint:eslint/no-debugger`, `oxlint:eslint/no-delete-var`, `oxlint:eslint/no-dupe-class-members`, `oxlint:eslint/no-dupe-else-if`, `oxlint:eslint/no-dupe-keys`, `oxlint:eslint/no-duplicate-case`, `oxlint:eslint/no-empty`, `oxlint:eslint/no-empty-character-class`, `oxlint:eslint/no-empty-pattern`, `oxlint:eslint/no-empty-static-block`, `oxlint:eslint/no-eval`, `oxlint:eslint/no-ex-assign`, `oxlint:eslint/no-extra-bind`, `oxlint:eslint/no-extra-boolean-cast`, `oxlint:eslint/no-fallthrough`, `oxlint:eslint/no-func-assign`, `oxlint:eslint/no-global-assign`, `oxlint:eslint/no-implied-eval`, `oxlint:eslint/no-import-assign`, `oxlint:eslint/no-invalid-regexp`, `oxlint:eslint/no-irregular-whitespace`, `oxlint:eslint/no-loss-of-precision`, `oxlint:eslint/no-misleading-character-class`, `oxlint:eslint/no-new-native-nonconstructor`, `oxlint:eslint/no-new-wrappers`, `oxlint:eslint/no-nonoctal-decimal-escape`, `oxlint:eslint/no-obj-calls`, `oxlint:eslint/no-promise-executor-return`, `oxlint:eslint/no-prototype-builtins`, `oxlint:eslint/no-redeclare`, `oxlint:eslint/no-regex-spaces`, `oxlint:eslint/no-self-assign`, `oxlint:eslint/no-self-compare`, `oxlint:eslint/no-setter-return`, `oxlint:eslint/no-shadow-restricted-names`, `oxlint:eslint/no-sparse-arrays`, `oxlint:eslint/no-this-before-super`, `oxlint:eslint/no-throw-literal`, `oxlint:eslint/no-undef`, `oxlint:eslint/no-unexpected-multiline`, `oxlint:eslint/no-unreachable`, `oxlint:eslint/no-unsafe-finally`, `oxlint:eslint/no-unsafe-negation`, `oxlint:eslint/no-unsafe-optional-chaining`, `oxlint:eslint/no-unused-expressions`, `oxlint:eslint/no-unused-labels`, `oxlint:eslint/no-unused-private-class-members`, `oxlint:eslint/no-unused-vars`, `oxlint:eslint/no-useless-assignment`, `oxlint:eslint/no-useless-backreference`, `oxlint:eslint/no-useless-catch`, `oxlint:eslint/no-useless-escape`, `oxlint:eslint/no-useless-rename`, `oxlint:eslint/no-var`, `oxlint:eslint/no-warning-comments`, `oxlint:eslint/no-with`, `oxlint:eslint/object-shorthand`, `oxlint:eslint/prefer-arrow-callback`, `oxlint:eslint/prefer-const`, `oxlint:eslint/prefer-object-has-own`, `oxlint:eslint/prefer-promise-reject-errors`, `oxlint:eslint/prefer-rest-params`, `oxlint:eslint/prefer-spread`, `oxlint:eslint/preserve-caught-error`, `oxlint:eslint/require-yield`, `oxlint:eslint/use-isnan`, `oxlint:eslint/valid-typeof`, `oxlint:import/consistent-type-specifier-style`, `oxlint:import/export`, `oxlint:import/no-namespace`, `oxlint:import/no-self-import`, `oxlint:jsx-a11y/alt-text`, `oxlint:no-only-tests/no-only-tests`, `oxlint:oxc/approx-constant`, `oxlint:oxc/bad-bitwise-operator`, `oxlint:oxc/bad-char-at-comparison`, `oxlint:oxc/bad-comparison-sequence`, `oxlint:oxc/bad-min-max-func`, `oxlint:oxc/bad-object-literal-comparison`, `oxlint:oxc/bad-replace-all-arg`, `oxlint:oxc/const-comparisons`, `oxlint:oxc/double-comparisons`, `oxlint:oxc/misrefactored-assign-op`, `oxlint:oxc/missing-throw`, `oxlint:oxc/no-accumulating-spread`, `oxlint:oxc/number-arg-out-of-range`, `oxlint:oxc/uninvoked-array-callback`, `oxlint:promise/no-multiple-resolved`, `oxlint:promise/no-return-in-finally`, `oxlint:quality/no-array-filter-map`, `oxlint:quality/no-chained-type-assertions`, `oxlint:quality/no-conditional-empty-object-spread`, `oxlint:quality/no-known-value-widening`, `oxlint:quality/no-reduce-accumulator-copy`, `oxlint:quality/no-reflect-apply`, `oxlint:quality/no-reflect-get`, `oxlint:quality/no-unknown-returns`, `oxlint:quality/no-unknown-type-aliases`, `oxlint:quality/no-unsafe-dictionary-type`, `oxlint:quality/no-widen-then-assert`, `oxlint:react/button-has-type`, `oxlint:react/checked-requires-onchange-or-readonly`, `oxlint:react/display-name`, `oxlint:react/error-boundaries`, `oxlint:react/exhaustive-deps`, `oxlint:react/globals`, `oxlint:react/immutability`, `oxlint:react/incompatible-library`, `oxlint:react/jsx-key`, `oxlint:react/jsx-no-comment-textnodes`, `oxlint:react/jsx-no-duplicate-props`, `oxlint:react/jsx-no-script-url`, `oxlint:react/jsx-no-target-blank`, `oxlint:react/jsx-no-undef`, `oxlint:react/jsx-props-no-spread-multi`, `oxlint:react/no-children-prop`, `oxlint:react/no-danger-with-children`, `oxlint:react/no-direct-mutation-state`, `oxlint:react/no-find-dom-node`, `oxlint:react/no-is-mounted`, `oxlint:react/no-render-return-value`, `oxlint:react/no-string-refs`, `oxlint:react/no-unescaped-entities`, `oxlint:react/no-unknown-property`, `oxlint:react/preserve-manual-memoization`, `oxlint:react/purity`, `oxlint:react/refs`, `oxlint:react/require-render-return`, `oxlint:react/rules-of-hooks`, `oxlint:react/set-state-in-effect`, `oxlint:react/set-state-in-render`, `oxlint:react/static-components`, `oxlint:react/unsupported-syntax`, `oxlint:react/use-memo`, `oxlint:react/void-dom-elements-no-children`, `oxlint:typescript/array-type`, `oxlint:typescript/await-thenable`, `oxlint:typescript/ban-ts-comment`, `oxlint:typescript/consistent-type-imports`, `oxlint:typescript/no-array-delete`, `oxlint:typescript/no-confusing-non-null-assertion`, `oxlint:typescript/no-duplicate-enum-values`, `oxlint:typescript/no-duplicate-type-constituents`, `oxlint:typescript/no-empty-object-type`, `oxlint:typescript/no-explicit-any`, `oxlint:typescript/no-extra-non-null-assertion`, `oxlint:typescript/no-floating-promises`, `oxlint:typescript/no-for-in-array`, `oxlint:typescript/no-import-type-side-effects`, `oxlint:typescript/no-misused-new`, `oxlint:typescript/no-misused-promises`, `oxlint:typescript/no-misused-spread`, `oxlint:typescript/no-non-null-asserted-nullish-coalescing`, `oxlint:typescript/no-non-null-asserted-optional-chain`, `oxlint:typescript/no-non-null-assertion`, `oxlint:typescript/no-require-imports`, `oxlint:typescript/no-unnecessary-parameter-property-assignment`, `oxlint:typescript/no-unnecessary-type-assertion`, `oxlint:typescript/no-unnecessary-type-constraint`, `oxlint:typescript/no-unsafe-argument`, `oxlint:typescript/no-unsafe-assignment`, `oxlint:typescript/no-unsafe-call`, `oxlint:typescript/no-unsafe-declaration-merging`, `oxlint:typescript/no-unsafe-function-type`, `oxlint:typescript/no-unsafe-member-access`, `oxlint:typescript/no-unsafe-return`, `oxlint:typescript/no-unsafe-type-assertion`, `oxlint:typescript/no-unsafe-unary-minus`, `oxlint:typescript/no-wrapper-object-types`, `oxlint:typescript/only-throw-error`, `oxlint:typescript/prefer-as-const`, `oxlint:typescript/prefer-namespace-keyword`, `oxlint:typescript/require-array-sort-compare`, `oxlint:typescript/return-await`, `oxlint:typescript/switch-exhaustiveness-check`, `oxlint:typescript/triple-slash-reference`, `oxlint:typescript/unbound-method`, `oxlint:typescript/use-unknown-in-catch-callback-variable`, `oxlint:unicorn/catch-error-name`, `oxlint:unicorn/consistent-empty-array-spread`, `oxlint:unicorn/consistent-function-scoping`, `oxlint:unicorn/no-abusive-eslint-disable`, `oxlint:unicorn/no-array-fill-with-reference-type`, `oxlint:unicorn/no-hex-escape`, `oxlint:unicorn/no-invalid-fetch-options`, `oxlint:unicorn/no-invalid-remove-event-listener`, `oxlint:unicorn/no-magic-array-flat-depth`, `oxlint:unicorn/no-typeof-undefined`, `oxlint:unicorn/no-unnecessary-slice-end`, `oxlint:unicorn/no-useless-promise-resolve-reject`, `oxlint:unicorn/no-useless-spread`, `oxlint:unicorn/numeric-separators-style`, `oxlint:unicorn/prefer-array-flat-map`, `oxlint:unicorn/prefer-array-index-of`, `oxlint:unicorn/prefer-array-some`, `oxlint:unicorn/prefer-at`, `oxlint:unicorn/prefer-dom-node-append`, `oxlint:unicorn/prefer-import-meta-properties`, `oxlint:unicorn/prefer-native-coercion-functions`, `oxlint:unicorn/prefer-node-protocol`, `oxlint:unicorn/prefer-number-properties`, `oxlint:unicorn/prefer-optional-catch-binding`, `oxlint:unicorn/prefer-set-has`, `oxlint:unicorn/prefer-set-size`, `oxlint:unicorn/prefer-single-call`, `oxlint:unicorn/prefer-string-raw`, `oxlint:unicorn/prefer-string-replace-all`, `oxlint:unicorn/prefer-string-slice`, `oxlint:unicorn/prefer-structured-clone`, `oxlint:unicorn/prefer-top-level-await`, `oxlint:unicorn/text-encoding-identifier-case`, `oxlint:vitest/require-awaited-expect-poll`

</details>

### fallow rules

From fallow's own issue registry (`fallow/base.json` turns `complexity-crap`, `policy-violation` and
`duplicate-exports` off). Boundary findings come out as `standard:forbidden-dependency` and
`standard:unmapped-file` (above). Each can be baselined with `pnpm exec check --save-baseline --rule <id>`, for
these 60 ids:

<details><summary>60 fallow rules</summary>

`fallow:absent-component-prop`, `fallow:boundary-call-violation`, `fallow:circular-dependency`, `fallow:code-duplication`, `fallow:constant-parameter`, `fallow:deprecated-export-in-use`, `fallow:dev-dependency-in-production`, `fallow:duplicate-export`, `fallow:duplicate-export-alias`, `fallow:duplicate-prop-shape`, `fallow:dynamic-segment-name-conflict`, `fallow:empty-catalog-group`, `fallow:high-cognitive-complexity`, `fallow:high-cyclomatic-complexity`, `fallow:invalid-client-export`, `fallow:long-file`, `fallow:misconfigured-dependency-override`, `fallow:misplaced-directive`, `fallow:mixed-client-server-barrel`, `fallow:namespace-escape`, `fallow:package-cycle`, `fallow:policy-violation`, `fallow:private-type-leak`, `fallow:prop-drilling`, `fallow:re-export-cycle`, `fallow:route-collision`, `fallow:stale-suppression`, `fallow:test-only-dependency`, `fallow:test-only-export`, `fallow:thin-wrapper`, `fallow:type-only-dependency`, `fallow:unlisted-binary`, `fallow:unlisted-dependency`, `fallow:unproduced-catch-tag`, `fallow:unprovided-inject`, `fallow:unrendered-component`, `fallow:unresolved-catalog-reference`, `fallow:unresolved-import`, `fallow:unused-catalog-entry`, `fallow:unused-class-member`, `fallow:unused-component-emit`, `fallow:unused-component-input`, `fallow:unused-component-output`, `fallow:unused-component-prop`, `fallow:unused-dependency`, `fallow:unused-dependency-override`, `fallow:unused-dev-dependency`, `fallow:unused-effect-layer`, `fallow:unused-enum-member`, `fallow:unused-export`, `fallow:unused-file`, `fallow:unused-load-data-key`, `fallow:unused-namespace-member`, `fallow:unused-optional-dependency`, `fallow:unused-protected-class-member`, `fallow:unused-server-action`, `fallow:unused-store-member`, `fallow:unused-svelte-event`, `fallow:unused-tagged-error`, `fallow:unused-type`

</details>
