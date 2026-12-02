/** The slice of vitest this fixture's test uses; vitest itself is not installed in fixture copies. */
declare module "vitest" {
  export const vi: { readonly mock: (path: string) => void }
  export const it: (name: string, body: () => void) => void
}
