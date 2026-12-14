/**
 * NPath's worked examples. The comment before each function is its NPath, and ends where the function starts;
 * npath.real.test.ts compares it with what oxlint reports. Never run or type-checked.
 */
declare const a: any, b: any, c: any, d: any, k: any, xs: any
declare const f: any, g: any, h: any, i: any

/* 1 */ function straight() { f(); g() }
/* 2 */ function ifThen() { if (a) f() }
/* 2 */ function ifElse() { if (a) f(); else g() }
/* 4 */ function ifIf() { if (a) f(); if (b) g() }
/* 3 */ function ifInIf() { if (a) { if (b) f() } }
/* 3 */ function ifAnd() { if (a && b) f() }
/* 2 */ function conditional() { return a ? b : c }
/* 2 */ function nullish() { return a ?? b }
/* 1 */ function optionalChain() { return a?.b }
/* 2 */ function forOf() { for (const x of xs) f(x) }
/* 3 */ function switchDefault() { switch (k) { case 1: f(); break; case 2: g(); break; default: h() } }
/* 3 */ function switchNoDefault() { switch (k) { case 1: f(); break; case 2: g() } }
/* 2 */ function tryCatch() { try { f() } catch { g() } }
/* 6 */ function tryCatchFinally() { try { if (a) f() } catch { g() } finally { if (b) h() } }
/* 24 */ function ifIfIfFor() { if (a) f(); if (b) g(); if (c) h(); for (const x of xs) if (d) i(x) }
/* 1000000000 */ function sixtyIfs() {
  if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f()
  if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f()
  if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f()
  if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f()
  if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f()
  if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f()
}
