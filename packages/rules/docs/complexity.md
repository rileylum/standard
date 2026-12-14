# check --complexity

`check --complexity` adds a list to check's output: every function in the project with its complexity, worst first.
Use it to see where code is hardest to follow, and whether a change made a function simpler or more complex.

```sh
pnpm exec check --complexity                  # the 10 worst, after the summary
pnpm exec check --complexity --format json    # every function, under "complexity"
pnpm exec check --complexity --affected       # only functions in the files this branch changed
```

## It is advice

The list is never a finding: it has no severity, it can't be baselined, and it never changes the exit code, even when
it can't be read. The right number depends on the code, as with test coverage, so don't simplify a function only to
lower its number. A function that is long because it lists cases plainly can be easier to read than the same cases
split over five helpers.

The limits check does enforce are separate, and they apply with or without the flag: `fallow:high-cognitive-complexity`,
and oxlint's `complexity`, `max-depth`, `max-params` and `max-lines-per-function`. The list also shows the functions
below those limits. `npath` and `fileFanIn` have no limit. Don't hold `nesting` and `lines` against oxlint's limits,
which count differently:

- `nesting` counts from 0 at the outermost decision point; `max-depth` counts that block as 1. A function with
  `nesting` 3 can already be four blocks deep, which is `max-depth`'s limit.
- `lines` includes blank lines and comments; `max-lines-per-function` skips them.

## Fields

Each row of `"complexity"` in the JSON is one function:

| Field | Meaning |
| --- | --- |
| `file` | the file, relative to the project root |
| `name` | where the function is in its file: `decode`, `Invoice.total` for a method, or `decode › Effect.suspend callback` for a callback with no name of its own (see [Names](#names)) |
| `line`, `col` | where the function starts, both counted from 1 |
| `cognitive` | cognitive complexity: how hard the control flow is to follow. Each branch, loop and run of logical operators adds to it, and nested ones add more |
| `cyclomatic` | cyclomatic complexity: the number of independent paths through the function, 1 when it has no branches. Each default value and each `?.` counts as a branch. `null` when oxlint gives no number for the function |
| `npath` | how many ways there are through the function from start to end: branches in a row multiply (see [NPath](#npath)). `null` when oxlint gives no number for the function |
| `nesting` | how deeply the function's deepest decision point is nested, counted from 0 at the outermost one; 0 too when it has none |
| `lines` | the function's length in lines, blank lines and comments included |
| `params` | how many parameters it takes |
| `fileFanIn` | how many files import the function's file, tests and type-only imports included, so every function in a file has the same number. `null` when fallow gives none for the file |

Two engines give the rows. fallow (`fallow health`) lists the functions, those in tests too, and gives everything but
`name`, `cyclomatic` and `npath`. Those three come from oxlint: `cyclomatic` from its `complexity` rule, and `name` and
`npath` from `standard/npath`, a rule of this package that only `--complexity` runs. So `cognitive` and `cyclomatic`
each come from the engine that has the limit on them, and the list and the limits agree. When `standard/npath` gives a
function no name, its row has fallow's, which is `<arrow>` or `<anonymous>` for a function the code doesn't name. fallow
doesn't report a function's exits, so the list doesn't either.

## NPath

`npath` shows what `cyclomatic` can't: three `if`s one after the other give a function `cyclomatic` 4 and `npath` 8,
and the same three inside each other give it 4 and 4. It is worked out from the code's shape. In this table A, B and C
stand for the NPaths of those parts:

| Code | NPath |
| --- | --- |
| a function's body, or a block | its statements' NPaths multiplied, or 1 when it is empty |
| `if (c) A else B` | A + B + the operators in `c`; without an `else`, B is 1 |
| `for`, `for…in`, `for…of`, `while`, `do…while` | the body + 1 + the operators in the condition, or in what it loops over |
| `switch (d)` | all the cases' statements added up + the operators in `d`, + 1 without a `default`; an empty case is 1 |
| `try A catch B finally C` | (A + B) × C; without a `catch`, B is 0, and without a `finally`, C is 1 |
| any other statement | 1 + the operators in it |

The operators are `&&`, `||`, `??` and `?:`, and each counts 1.

- A function inside another has a row of its own, and adds nothing to the one around it.
- Operators in the parameters' defaults count as a statement before the body, and an arrow function's expression counts
  as a `return` of it.
- A case that runs on into the next one counts only its own statements.
- Not counted: `?.`, `&&=`, `||=` and `??=`, and the operators in a `for`'s first and last parts or in a `case`'s test.
  oxlint's `complexity` counts all of these, and default values, so `npath` can be lower than `cyclomatic`.
- The number stops at 1000000000, which means at least that many.

## Order

Rows are sorted by `cognitive`, then `cyclomatic`, then `lines`, highest first, with a `null` `cyclomatic` after every
number. Ties are in order of `file`, `line` and `col`, so two runs on the same code give the same list. `npath` and
`fileFanIn` don't change the order. Human output shows the first 10 and says how many there are; JSON is never cut.

## Functions the engines don't match

check joins what the two engines give by place: a function fallow lists and one oxlint reports are the same function
when they start at the same file, line and column. What doesn't match is counted, so nothing goes missing unsaid: the
JSON has the counts under `"unmatched"`, and human output has a line for them when one isn't 0.

| Count | In the list | What it counts |
| --- | --- | --- |
| `fallowOnly` | yes, with fallow's `name`, and `null` for `cyclomatic` and `npath` | a function with a disable comment for oxlint's `complexity`; one that starts on line 1 of a file with a UTF-8 byte order mark; one in a file oxlint can't parse; a component's template, which fallow lists as `<template>`: the markup of a `.vue`, `.svelte` or `.astro` file, or of an Angular component |
| `oxlintOnly` | no | the value of a class field, unless it is a function; a static block; a function without a body, such as a `declare function`, an overload signature or an abstract method; a function in a file fallow skips, such as one in most folders whose name starts with a dot |
| `npathMissing` | yes, with fallow's `name`, and `null` for `npath` | a function with a disable comment for `standard/npath`; every function in a file on which the `standard/npath` plugin fails, which oxlint reports as `Error running JS plugin.`, with no rule code |

A byte order mark puts oxlint's column on line 1 three higher than fallow's. So a function that starts there is counted
twice, under `fallowOnly` and under `oxlintOnly`.

## With --affected

The list holds only the functions in the changed files (`docs/affected.md` says which files those are), including the
functions in them you didn't touch. When there are none, human output says `No functions in the changed files.`
`unmatched` counts only those files' functions too, but `fileFanIn` still counts the importers in the whole project.

## Comparing two runs

check doesn't compare runs itself. Run it with `--format json` before and after the change, and compare the rows. Use
the same version of `@standard/rules` for both, since a row can change with it: up to 0.5.0, `cyclomatic` was fallow's
count, which is 1 to 4 lower than oxlint's for 2–3% of functions, and up to 0.7.0, `name` was fallow's, which doesn't
say where a function is. A `null` means not measured, not 0.

A row is identified by `file`, `name`, `line` and `col` together. The position moves when code above the function moves:
the same function can have another `line` after a change that didn't touch it. Its name stays, so match rows by `file`
and `name` before you call one new.

Rows can still share both:

- two callbacks in one function whose paths end the same: two `xs.map(…)`, or `a().filter(…)` and `b().filter(…)`,
  which both end in `.filter callback`;
- two tests with the same title, or with titles that start with the same 40 characters;
- the getter and the setter of one property;
- functions whose names were cut at 300 characters.

Match those by their order in the file. That gives the wrong pairs when the change swapped two of them, or added or
removed one, so read the code at each row's `line` when a pair looks wrong.

A name can also go to another function, when that one is added before it in the same expression. `run callback #2` is
another callback once the call takes a new one before it, and so is `decode` in `const decode = memo(…)`. So is
`xs.map callback` once a new `map` comes first, as in `xs.map(added).map(…)`. A function added after it takes no name
from it.

### Names

A function that the code names has that name, with its class or object in front when it is in one:

| Code | `name` |
| --- | --- |
| `function decode() {}`, `const decode = () => …` | `decode` |
| `const decode = memo(() => …)`, `const decode = Effect.fn("decode")(function*() { … })` | `decode`: when the value of a variable or a property is a call, its name goes to the function that is the call's first argument. Any other function in the value has a path, such as the one in `const job = pipe(a, map(() => …))` |
| `class Invoice { total() {} }` | `Invoice.total`, and `Invoice.constructor` for its constructor |
| `const port = { read: () => … }` | `port.read`: an object, or a class without a name, goes by the variable or the property it is the value of, or by what it is assigned to. With none of these, what is in it has a path |
| `class K { get [Symbol.iterator]() {} }` | `K.[Symbol.iterator]`: a computed or a numeric key is as the code has it |
| `it("adds two numbers", () => …)`, `it.each(rows)("adds %i", () => …)` | `it("adds two numbers")` and `it.each()("adds %i")`, for any call by name whose first argument is text. It is the name only when no function is around it, or one with such a name, like the `describe(…)`, `describe.each(…)(…)` or `layer(…)(…)` around a test |
| `export default () => …` | `default` |

A call of a method on what another call gives doesn't pass the name on. In `const kept = xs.map(…).filter(…)` both
callbacks have a path, and so has the one in `const kept = load().filter(…)`, whether `load()` is awaited or not. A
function that comes after another one in the value doesn't have the name either, such as the one passed to `sort` in
`const kept = [...xs.map(…)].sort(…)`. Otherwise `kept` would be another callback as soon as a change adds a call to
`const kept = xs.map(…)`.

Any other function has a path: the name of the function around it, or `<module>` when there is none, then ` › ` and what
the function is in there:

| Where the function is | The end of its path |
| --- | --- |
| passed to a call | what is called, then `callback`: `Effect.suspend callback`, `new Promise callback`. Only the end of it when it isn't just names: `.map callback` for `a().map(…)`, `f() callback` for `f()(…)`, `[…] callback` for `a[b](…)`. When it ends in no name either, its syntax: `<LogicalExpression> callback` for `(a ?? b)(…)` |
| passed to a call whose first argument is text | the text as well: `Effect.catchTag("GitFailed") callback`, or `it("adds two numbers") callback` for a test in a `rows.forEach(…)` |
| passed to a call that takes more than one function | which argument it is as well: `Effect.catchIf callback #2` |
| in an object or a class without a name | its key: `<object>.onSome`, `<class>.total` |
| assigned | what it is assigned to: `exports.run =`, or `<target> =` when that isn't just names, as in `handlers[0] = () => …` |
| anywhere else | `return`, `arrow body`, `default` (a default value), `array element`, `conditional` (in a `?:`), `logical` (beside a `??`, say), `iife` (called where it is written), `destructured init` (the value of a `const { … }`), `default export` (one with a type assertion), or the name of the syntax around it, such as `AwaitExpression` |

Text is cut after 40 characters, and then ends in `...`: a title, and any key that isn't an identifier. A control
character in it, such as a line break, is a space in the name. So is a backtick in a title, and a `"` there has a `\` in
front. A name has 300 characters at most: a longer one is cut there, and ends in `...` too. Text can hold ` › ` itself,
so don't split a name there.

So in `const list = () => Effect.gen(function*() { yield* Effect.mapError(run, () => …) })` the functions are `list`,
`list › Effect.gen callback` and `list › Effect.gen callback › Effect.mapError callback`. In Effect-style code much of
the complexity is in such callbacks: the row of `list` can show `cognitive` 0 while a callback inside it shows 11.

A path changes when the function around it is renamed, or when the function is passed to something else. The row then
shows as gone, and another as new.

## When it can't be read

If an engine's complexity run fails, check goes on: it prints the findings, exits and saves a baseline as it would
without the flag. The JSON and one line on stderr say what is missing, and why:

| | In the JSON | On stderr |
| --- | --- | --- |
| both engines ran | `"complexity"` and `"unmatched"` | |
| oxlint's run failed | `"complexity"`, with `null` for every `cyclomatic` and `npath` and fallow's `name` in every row, `"unmatched": null`, and `"oxlintUnavailable": "<reason>"` | `cyclomatic and npath unavailable: <reason>` |
| `fallow health` failed | only `"complexityUnavailable": "<reason>"` | `complexity list unavailable: <reason>` |

Human output says `not measured` for a `null` in a row. `"unmatched"` comes with every list, and is `null` when oxlint's
run failed, because nothing was matched. A missing `"complexity"` means not available, and an empty one means there was
no function to list.

When oxlint's run failed for only one of two runs you compare, their names come from different engines:
`Invoice.total` in one is `total` in the other, and a path in one is `<arrow>`, `<anonymous>` or a shorter name, such as
a variable's, in the other. A row whose two names differ shows as gone and as new, though its function may not have
changed. One whose names agree matches as before.
