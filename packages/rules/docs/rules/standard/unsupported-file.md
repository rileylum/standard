---
id: standard:unsupported-file
fix: TSX/JSX isn't supported by this version of the standard; keep UI code out of checked modules or wait for a release that supports it.
adr: context-map
since: 0.1.0
---

# standard:unsupported-file

Reported on each `.tsx` or `.jsx` file git sees under the root (tracked, or untracked and not ignored), with no line.

**What it catches:** TSX and JSX source. This version of the standard doesn't support them: its inline-suppression
scanner reads JSX text as code (a URL inside a tag looks like a `//` comment), and no fixture proves the engines'
rules on UI code. Rather than pass such a file half-checked, `check` fails on it.

**Example:** `src/ui/view.tsx is TSX/JSX, which this version of the standard doesn't check.`

**Fix:** keep UI code out of the project `check` runs on (a separate package with its own tooling), or wait for a
release of the standard that supports TSX/JSX.

**Baselinable:** No: `standard:*` rules are never baselined.

**Why:** [context-map](../../adr/context-map.md).
