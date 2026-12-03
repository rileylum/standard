/** A 1-based position in a source text. */
interface Position {
  readonly line: number
  readonly col: number
}

type Path = ReadonlyArray<string | number>

/** A cursor over a text that keeps the 1-based line and column of the character it is at. */
const cursor = (text: string) => {
  let index = 0
  let line = 1
  let col = 1

  const peek = (): string | undefined => text[index]
  const atEnd = (): boolean => index >= text.length
  const advance = (): string => {
    const char = text[index] ?? ""
    index += 1
    if (char === "\n") {
      line += 1
      col = 1
    } else {
      col += 1
    }
    return char
  }
  const skipSpace = () => {
    while (/\s/.test(text[index] ?? "")) {
      advance()
    }
  }
  const readString = (): string => {
    advance()
    let value = ""
    while (!atEnd() && peek() !== "\"") {
      const char = advance()
      value += char === "\\" ? advance() : char
    }
    advance()
    return value
  }
  const skipScalar = () => {
    while (!atEnd() && !/[\s,\]}]/.test(peek() ?? "")) {
      advance()
    }
  }
  return {
    peek,
    atEnd,
    advance,
    skipSpace,
    readString,
    skipScalar,
    offset: (): number => index,
    position: (): Position => ({ line, col })
  }
}

/**
 * Where each string value in a JSON text starts, keyed by its path (object keys and array indexes). A small scanner,
 * not a validator: it assumes the text already parsed, and stops quietly on anything it doesn't expect.
 */
export const stringPositions = (text: string): ReadonlyMap<string, Position> => {
  const positions = new Map<string, Position>()
  const at = cursor(text)

  const readValue = (path: Path): void => {
    at.skipSpace()
    const char = at.peek()
    if (char === "\"") {
      const start = at.position()
      at.readString()
      positions.set(JSON.stringify(path), start)
    } else if (char === "{") {
      readContainer("}", (count) => {
        at.skipSpace()
        const key = at.peek() === "\"" ? at.readString() : String(count)
        at.skipSpace()
        if (at.peek() === ":") {
          at.advance()
        }
        readValue([...path, key])
      })
    } else if (char === "[") {
      readContainer("]", (count) => readValue([...path, count]))
    } else {
      at.skipScalar()
    }
  }

  const readContainer = (close: string, readItem: (count: number) => void) => {
    at.advance()
    let count = 0
    at.skipSpace()
    while (!at.atEnd() && at.peek() !== close) {
      const before = at.offset()
      readItem(count)
      count += 1
      at.skipSpace()
      if (at.peek() === ",") {
        at.advance()
      }
      at.skipSpace()
      if (at.offset() === before) {
        return
      }
    }
    at.advance()
  }

  readValue([])
  return positions
}

/** The position of the string value at a path, if the text has one there. */
export const positionOf = (positions: ReadonlyMap<string, Position>, path: Path): Position | undefined =>
  positions.get(JSON.stringify(path))
