/**
 * The fallow module's public entry: what other modules may take from fallow/ (the docs-coverage tests compare the
 * generated catalog with fallow's registry). gen-docs.ts stays an entry that node runs by path.
 */
export { generate, outputDir, readRegistry, sinceOnDisk } from "./gen-docs.ts"
