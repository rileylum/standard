/** A 1-based position in a source text. */
export interface Position {
  readonly line: number
  readonly col: number
}

type Path = ReadonlyArray<string | number>

/**
 * Where each string value in a JSON text starts, keyed by its path (object keys and array indexes). A small scanner,
 * not a validator: it assumes the text already parsed, and stops quietly on anything it doesn't expect.
 */
export const stringPositions = (text: string): ReadonlyMap<string, Position> => {
  const positions = new Map<string, Position>()
  let index = 0
  let line = 1
  let col = 1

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
    while (/\s/.test(text[index] ?? "")) advance()
  }
  const readString = (): string => {
    advance()
    let value = ""
    while (index < text.length && text[index] !== "\"") {
      const char = advance()
      value += char === "\\" ? advance() : char
    }
    advance()
    return value
  }
  const skipScalar = () => {
    while (index < text.length && !/[\s,\]}]/.test(text[index] ?? "")) advance()
  }

  const readValue = (path: Path): void => {
    skipSpace()
    const char = text[index]
    if (char === "\"") {
      const at = { line, col }
      readString()
      positions.set(JSON.stringify(path), at)
    } else if (char === "{") {
      readContainer("}", (count) => {
        skipSpace()
        const key = text[index] === "\"" ? readString() : String(count)
        skipSpace()
        if (text[index] === ":") advance()
        readValue([...path, key])
      })
    } else if (char === "[") {
      readContainer("]", (count) => readValue([...path, count]))
    } else {
      skipScalar()
    }
  }

  const readContainer = (close: string, readItem: (count: number) => void) => {
    advance()
    let count = 0
    skipSpace()
    while (index < text.length && text[index] !== close) {
      const before = index
      readItem(count)
      count += 1
      skipSpace()
      if (text[index] === ",") advance()
      skipSpace()
      if (index === before) return
    }
    advance()
  }

  readValue([])
  return positions
}

/** The position of the string value at a path, if the text has one there. */
export const positionOf = (positions: ReadonlyMap<string, Position>, path: Path): Position | undefined =>
  positions.get(JSON.stringify(path))
