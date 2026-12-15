import { stripVTControlCharacters } from "node:util"

/**
 * Text from the project or from a tool, made safe to print: a file name or a message can hold newlines and escape
 * sequences, which must not break the report's lines or drive the reader's terminal.
 */

/** The text with each control character written as \xNN. */
export const escaped = (text: string): string =>
  text.replaceAll(/\p{Cc}/gu, (char) => `\\x${char.charCodeAt(0).toString(16).padStart(2, "0")}`)

/** The text on one line, without colours, cut to the given length. */
export const oneLine = (text: string, longest = 1000): string => {
  const line = escaped(stripVTControlCharacters(text).replaceAll(/\s+/gu, " ").trim())
  return line.length > longest ? `${line.slice(0, longest)}…` : line
}
