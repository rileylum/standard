/** A score with deep, branching logic: cognitive complexity above 15. */
export const score = (a: number, b: number, c: number): number => {
  let total: number
  if (a > 0) {
    if (b > 0) {
      if (c > 0) {
        if (a > b && b > c || c > a) {
          total = 1
        } else {
          total = 2
        }
      } else {
        total = 3
      }
    } else {
      total = 4
    }
  } else {
    total = 5
  }
  return total
}
