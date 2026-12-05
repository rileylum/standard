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

## Consequences

- Code over a limit is split, not annotated: inline suppressions fail `check` (`standard:inline-suppression`).
- Existing code that exceeds a limit when a project adopts the standard, or when a limit tightens, goes into the
  project's baseline (`check --save-baseline --rule <id> --adr docs/adr/<name>.md`, the ADR saying why), so it doesn't break the build but can't grow.
