# ADR: Ambient effects only in platform/

Status: accepted · Since: 0.1.0

## Context

Code that reads the environment, the clock, the console, the network or child processes directly can't be tested
without the real thing, and hides its dependencies (decisions 7, 20). The standard puts every such reach into one
module, `platform/`, which wraps it in services that the rest of the code is given through layers.

## Decision

The oxlint preset bans, outside any `**/platform/**` folder:

- `console` (`no-console`);
- `process.env` and `Date.now` (`no-restricted-properties`). Keeping `process.env` in platform/ also enforces decision
  20's "one config reader": the Config service there is the only reader;
- the global `fetch` (`no-restricted-globals`);
- `node:child_process`, `child_process` and `node-pty` (`no-restricted-imports`).

Inside `platform/` these are allowed. The Effect v3 package ban ([effect-v4-only](effect-v4-only.md)) shares
`no-restricted-imports` and stays on in platform/ too.

## Consequences

- A module that needs one of these declares a dependency on a platform service, and its tests provide a test layer.
- Any folder named `platform` is exempt, wherever it sits. The context map (standard.json) decides which modules may
  use platform/.
