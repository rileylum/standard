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
`fallow:high-cyclomatic-complexity`, and oxlint's `complexity`, `max-depth`, `max-params` and
`max-lines-per-function`. The list also shows the functions below those limits. Don't hold its `nesting` and `lines`
against oxlint's limits, which count differently:

- `nesting` counts from 0 at the outermost decision point; `max-depth` counts that block as 1. A function with
  `nesting` 3 can already be four blocks deep, which is `max-depth`'s limit.
- `lines` includes blank lines and comments; `max-lines-per-function` skips them.

## Fields

Each row of `"complexity"` in the JSON is one function:

| Field | Meaning |
| --- | --- |
| `file` | the file, relative to the project root |
| `name` | the function's name; `<arrow>` or `<anonymous>` when it has none |
| `line`, `col` | where the function starts, both counted from 1 |
| `cognitive` | cognitive complexity: how hard the control flow is to follow. Each branch, loop and run of logical operators adds to it, and nested ones add more |
| `cyclomatic` | cyclomatic complexity: the number of independent paths through the function, 1 when it has no branches |
| `nesting` | how deeply the function's deepest decision point is nested, counted from 0 at the outermost one; 0 too when it has none |
| `lines` | the function's length in lines, blank lines and comments included |
| `params` | how many parameters it takes |

The numbers come from fallow (`fallow health`), the engine behind check's cognitive-complexity limit, so the list and
that limit agree. fallow doesn't report a function's exits, so the list doesn't either. Tests are listed too.

## Order

Rows are sorted by `cognitive`, then `cyclomatic`, then `lines`, highest first. Ties are in order of `file`, `line` and
`col`, so two runs on the same code give the same list. Human output shows the first 10 and says how many there are;
JSON is never cut.

## With --affected

The list holds only the functions in the changed files (`docs/affected.md` says which files those are), including the
functions in them you didn't touch. When there are none, human output says
`No functions in the changed files.`

## Comparing two runs

check doesn't compare runs itself. Run it with `--format json` before and after the change, and compare the rows.

A row is identified by `file`, `name`, `line` and `col` together. The position moves when code above the function moves:
the same function can have another `line` after a change that didn't touch it. Match a named row that moved by `file`
and `name` before you call it new.

Unnamed functions can't be matched that way. They share the names `<arrow>` and `<anonymous>`, so within one run only
`line` tells them apart, and `col` when two start on the same line. Once code above them moves, nothing in the row says
which one it was. This matters most in Effect-style code, where much of the complexity sits in unnamed callbacks: the
named function around one can show `cognitive` 0 while the callback inside it shows 11. To compare them, use their order
in the file, which holds as long as the change added, removed or moved no unnamed function there, or read the code at
each row's `line` and go by the named function around it.

## When it can't be read

If `fallow health` fails, check goes on without the list: it prints the findings, exits and saves a baseline as it
would without the flag. stderr gets one line, `complexity list unavailable: <reason>`, and the JSON has
`"complexityUnavailable": "<reason>"` in place of `"complexity"`. So a missing `"complexity"` means not available,
and an empty one means there was no function to list.
