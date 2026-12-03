/** A comment in JS/TS source: its text, delimiters included, and the index where it starts. */
interface Comment {
  readonly text: string
  readonly start: number
}

const KEYWORDS_BEFORE_REGEX = new Set([
  "return",
  "typeof",
  "instanceof",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "throw",
  "case",
  "do",
  "else",
  "yield",
  "await"
])

/** Keywords whose parenthesised condition is followed by a statement, so a `/` after its `)` starts a regex. */
const CONDITION_KEYWORDS = new Set(["if", "while", "for", "with"])

/** What last holds after the `)` that closes an if/while/for/with condition: a statement, so a regex, may follow. */
const AFTER_CONDITION = "(condition)"

/** Whether a `/` after this last significant token starts a regex literal rather than a division. */
const regexAllowed = (last: string): boolean => {
  if (last === "" || last === AFTER_CONDITION) {
    return true
  }
  if (/[\w$]$/.test(last)) {
    return KEYWORDS_BEFORE_REGEX.has(last)
  }
  return !/[)\]}]$/.test(last)
}

/** The index just past a quoted string that starts at i. */
const skipString = (source: string, i: number): number => {
  const quote = source[i]
  let j = i + 1
  while (j < source.length && source[j] !== quote && source[j] !== "\n") {
    j += source[j] === "\\" ? 2 : 1
  }
  return j + 1
}

/** The index just past a regex literal's body, at its closing slash, that starts at i. */
const regexBodyEnd = (source: string, i: number): number => {
  let j = i + 1
  let inClass = false
  while (j < source.length && source[j] !== "\n") {
    const char = source[j]
    if (char === "\\") {
      j += 2
      continue
    }
    if (char === "/" && !inClass) {
      return j
    }
    if (char === "[" || char === "]") {
      inClass = char === "["
    }
    j += 1
  }
  return j
}

/** The index just past a regex literal, flags included, that starts at i. */
const skipRegex = (source: string, i: number): number => {
  let j = regexBodyEnd(source, i) + 1
  while (j < source.length && /[a-z]/i.test(source[j] ?? "")) {
    j += 1
  }
  return j
}

interface State {
  readonly source: string
  i: number
  last: string
  /** One entry per open template literal: the brace depth of the code inside its current ${. */
  readonly templates: Array<number>
  /** One entry per open parenthesis: whether it opens an if/while/for/with condition. */
  readonly parens: Array<boolean>
  readonly comments: Array<Comment>
}

/** Skips template text from state.i (just inside a backtick, or after a closing }) to its end or the next ${. */
const skipTemplateText = (state: State): void => {
  const { source } = state
  while (state.i < source.length) {
    const char = source[state.i]
    if (char === "\\") {
      state.i += 2
    } else if (char === "`") {
      state.i += 1
      state.last = "`"
      return
    } else if (char === "$" && source[state.i + 1] === "{") {
      state.i += 2
      state.templates.push(0)
      state.last = "${"
      return
    } else {
      state.i += 1
    }
  }
}

const readComment = (state: State): void => {
  const { source } = state
  const block = source[state.i + 1] === "*"
  const end = block ? source.indexOf("*/", state.i + 2) : source.indexOf("\n", state.i)
  const stop = end === -1 ? source.length : end
  state.comments.push({ text: source.slice(state.i, stop), start: state.i })
  state.i = block && end !== -1 ? stop + 2 : stop
}

/** Handles braces, which also open and close the code inside a template literal's ${…}. */
const readBrace = (state: State, char: string): void => {
  const top = state.templates.length - 1
  state.i += 1
  state.last = char
  if (top < 0) {
    return
  }
  const depth = state.templates[top] ?? 0
  if (char === "{") {
    state.templates[top] = depth + 1
  } else if (depth > 0) {
    state.templates[top] = depth - 1
  } else {
    state.templates.pop()
    skipTemplateText(state)
  }
}

/**
 * Reads a word. `for await (` is a for condition, so await right after for leaves last at for; a condition keyword
 * after `.` is a property (`items.with(0, x)`), not a keyword, so it's kept with its dot.
 */
const readWord = (state: State): void => {
  const match = /^[\w$]+/.exec(state.source.slice(state.i, state.i + 256))
  const word = match?.[0] ?? state.source[state.i] ?? ""
  state.i += word.length
  if (word === "await" && state.last === "for") {
    return
  }
  state.last = state.last === "." && CONDITION_KEYWORDS.has(word) ? `.${word}` : word
}

/** Tracks parentheses, so the `)` that closes an if/while/for/with condition lets a regex follow. */
const readParen = (state: State, char: string): void => {
  state.i += 1
  if (char === "(") {
    state.parens.push(CONDITION_KEYWORDS.has(state.last))
    state.last = char
  } else {
    state.last = state.parens.pop() === true ? AFTER_CONDITION : char
  }
}

/** Reads a string, template, regex or comment starting at state.i; false when none starts there. */
const readLiteralOrComment = (state: State, char: string): boolean => {
  const next = state.source[state.i + 1]
  if (char === "/" && (next === "/" || next === "*")) {
    readComment(state)
  } else if (char === "'" || char === "\"") {
    state.i = skipString(state.source, state.i)
    state.last = "\""
  } else if (char === "`") {
    state.i += 1
    skipTemplateText(state)
  } else if (char === "/" && regexAllowed(state.last)) {
    state.i = skipRegex(state.source, state.i)
    state.last = "/re/"
  } else {
    return false
  }
  return true
}

const step = (state: State): void => {
  const char = state.source[state.i] ?? ""
  if (readLiteralOrComment(state, char)) {
    return
  }
  if (char === "{" || char === "}") {
    readBrace(state, char)
  } else if (char === "(" || char === ")") {
    readParen(state, char)
  } else if (/\s/.test(char)) {
    state.i += 1
  } else if (/[\w$]/.test(char)) {
    readWord(state)
  } else {
    state.i += 1
    state.last = char
  }
}

/** Every comment in JS/TS source, skipping strings, template text and regex literals. */
export const comments = (source: string): ReadonlyArray<Comment> => {
  const state: State = { source, i: 0, last: "", templates: [], parens: [], comments: [] }
  while (state.i < source.length) {
    step(state)
  }
  return state.comments
}
