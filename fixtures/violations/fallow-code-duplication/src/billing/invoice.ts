/** Totals for a list of amounts. */
export const summarize = (items: ReadonlyArray<number>): string => {
  const total = items.reduce((sum, item) => sum + item, 0)
  const largest = items.reduce((max, item) => (item > max ? item : max), 0)
  const smallest = items.reduce((min, item) => (item < min ? item : min), largest)
  const average = items.length === 0 ? 0 : total / items.length
  return `total ${total}, largest ${largest}, smallest ${smallest}, average ${average}`
}
