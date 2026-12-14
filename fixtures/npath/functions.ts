/**
 * Every kind of function NPath is reported for, and what isn't one, marked as in examples.ts: a function without a
 * mark must not be reported. Never run or type-checked.
 */
declare const a: any, b: any, c: any, xs: any
declare const f: any, g: any
declare function signature(x: any): void

/* 2 */ async function asyncDeclaration() { if (a) await f() }
/* 2 */ function* generator() { yield a ? b : c }
const expression = /* 2 */ function () { if (a) f() }
const named = /* 2 */ function inner() { if (a) f() }
const arrow = /* 2 */ () => { if (a) f() }
// An arrow's expression body counts as the return of it.
const concise = /* 2 */ () => a ? b : c
const asyncConcise = /* 1 */ async () => f()

// The operators of the parameters' defaults count as a declaration before the body.
/* 4 */ function defaults(x = a ?? b) { if (x) f() }
const destructured = /* 6 */ ({ x = a ?? b, y = a || b }) => x ? y : c

// A function in another counts 1 there, whatever it holds, and has its own number.
/* 2 */ function outer() { if (a) f(); /* 2 */ function inner() { if (b) g() } }
/* 1 */ function callback() { xs.map(/* 4 */ (x = a ?? b) => x ? b : c) }
/* 2 */ function leftOperand() { return /* 3 */ function () { if (a && b) f() } || c }

const members = {
  method/* 2 */ () { if (a) f() },
  get value/* 2 */ () { return a ?? b },
  set value/* 2 */ (x: any) { if (x) f() },
  property: /* 2 */ () => a ? b : c
}

abstract class Box {
  // A field's initialiser and a static block aren't functions, though oxlint's complexity rule lists both.
  field = a ? b : c
  accessor auto = a ? b : c
  static { if (a) f() }
  arrowField = /* 2 */ () => a ? b : c
  constructor/* 1 */ (readonly x: any) {}
  method/* 2 */ () { if (a) f() }
  static stat/* 2 */ () { if (a) f() }
  #hidden/* 2 */ () { if (a) f() }
  get value/* 2 */ () { return a ?? b }
  set value/* 2 */ (x: any) { if (x) f() }
  abstract missing(x: any): void
  overloaded(x: string): void
  overloaded/* 2 */ (x: any): void { if (x) f() }
}

// A class in a function is one statement of it: 1, plus the operators anywhere in the class but in its methods.
/* 4 */ function classInside() {
  class Local extends (a ? Box : Object) {
    field = b ? 1 : 2
    static { if (a ?? b) f() }
    method/* 2 */ () { if (a) f() }
  }
  return Local
}

export default /* 1 */ function () {}
