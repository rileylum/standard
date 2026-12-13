/**
 * The parts of NPath's definition that no worked example covers, marked as in examples.ts.
 * Never run or type-checked.
 */
declare const a: any, b: any, c: any, d: any, k: any, xs: any
declare const f: any, g: any, h: any

// An if adds its test's operators, with an else or without one; an else if is an if in the else.
/* 3 */ function ifOrElse() { if (a || b) f(); else g() }
/* 3 */ function elseIf() { if (a) f(); else if (b) g(); else h() }

// A loop adds 1 and the operators of its condition or iterable: not those of a for's first and last parts.
/* 3 */ function whileAnd() { while (a && b) f() }
/* 3 */ function doWhileOr() { do f(); while (a || b) }
/* 3 */ function forCondition() { for (let n = a ? 0 : 1; n < 9 && b; n += c ? 1 : 2) f() }
/* 2 */ function forEver() { for (;;) f() }
/* 3 */ function forInNullish() { for (const x in a ?? b) f(x) }
/* 3 */ function forOfNullish() { for (const x of a ?? b) f(x) }

// A switch adds the operators of what it switches on, not those of a case's test.
/* 4 */ function switchNullish() { switch (a ?? b) { case 1: f(); break; case 2: g() } }
/* 2 */ function switchTrue() { switch (true) { case a && b: f() } }
// An empty case counts 1. One without a break counts its own statements, not the next case's.
/* 3 */ function switchEmptyCase() { switch (k) { case 1: case 2: f() } }
/* 5 */ function switchNoBreak() { switch (k) { case 1: if (a) f(); if (b) g(); default: h() } }

// A try without a catch adds nothing for it, and one without a finally multiplies by 1.
/* 2 */ function tryFinally() { try { if (a) f() } finally { g() } }
/* 3 */ function tryCatchIf() { try { f() } catch { if (a) g() } }

// A block and a label count as what they hold.
/* 4 */ function block() { { if (a) f() } if (b) g() }
/* 3 */ function labelled() { out: for (const x of xs) { if (a) break out } }

// Any other statement is 1 plus its operators; a logical assignment (??=, &&=, ||=) isn't one of them.
/* 4 */ function declaration() { const x = a && b || c ? 1 : 2; f(x) }
/* 3 */ function expression() { f(a && b, c ? 1 : 2) }
/* 2 */ function throwing() { throw a ?? b }
/* 6 */ function returns() { if (a) return b ? 1 : 2; return c ?? d }
/* 1 */ function assignments() { let x = a; x ??= b; x &&= c; x ||= d; return x }
// An operator counts in its own statement only, even right where the one before it ends.
/* 2 */ function adjacent() { f();a && b }

// Below the cap (sixtyIfs in examples.ts) a number is exact: 2 ** 29.
/* 536870912 */ function twentyNineIfs() {
  if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f()
  if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f()
  if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f(); if (a) f()
}
