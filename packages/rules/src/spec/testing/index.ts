import { aliasOffsets } from "../index.ts"

/** The spec module's test support. */

/** The offset at which the node each alias in a pnpm-workspace.yaml names starts, in document order; undefined for none. */
export const aliasTargets = (text: string): ReadonlyArray<number | undefined> => aliasOffsets(text)
