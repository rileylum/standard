/**
 * Exclude globs for vitest, one `<folder>/**` per linked git worktree strictly under root (the project's git
 * toplevel), relative to root and sorted. None when root has no .git.
 */
export declare const worktreeExcludes: (root: string) => Array<string>
