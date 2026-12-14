# ADR: Size limits

Status: accepted · Since: 0.1.0

## Context

Long functions, deep nesting and long parameter lists are where agents and people both lose track of a change.
The standard sets fixed limits rather than leaving size to review.

## Decision

The oxlint preset sets, at error:

| Rule | Limit |
| --- | --- |
| `complexity` | 12 |
| `max-depth` | 4 |
| `max-params` | 4 |
| `max-lines-per-function` | 80, not counting blank lines and comments |
| `max-lines` | 400 per file, not counting blank lines and comments |

`complexity` is the only limit on cyclomatic complexity. fallow counts it too, with a limit of 20, but `check` doesn't
report that one (`fallow:high-cyclomatic-complexity`): one metric gets one limit. In the code we measured, fallow's
count is never higher than oxlint's, which also counts default values and every `?.`, so a function over 20 in fallow
is already over 12 in oxlint.

The exception is a function with a class inside it. fallow counts the class's field initialisers and static blocks
toward the function, while oxlint measures each of them on its own. So such a function can be over 20 in fallow with no
finding, but each initialiser and each block is still held to oxlint's 12.

fallow keeps the limit on cognitive complexity, which oxlint doesn't measure (`fallow:high-cognitive-complexity`, 15).

## Consequences

- Code over a limit is split, not annotated: inline suppressions fail `check` (`standard:inline-suppression`).
- Existing code that exceeds a limit when a project adopts the standard, or when a limit tightens, goes into the
  project's baseline (`check --save-baseline --rule <id> --adr docs/adr/<name>.md`, the ADR saying why), so it doesn't break the build but can't grow.
- The baseline counts findings, not how far each one is over its limit. A function baselined for `complexity` can get
  more complex without a new finding.
