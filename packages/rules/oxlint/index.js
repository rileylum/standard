// @ts-check
import { fileURLToPath } from "node:url";

/**
 * The oxlint module's public entry: what other modules may take from oxlint/. It's JavaScript like the preset,
 * because Node won't strip types from files under node_modules. The preset and plugins stay entries that oxlint
 * itself loads by path.
 */

/** The standard's oxlint preset, as a file path for `oxlint -c`. */
export const presetPath = fileURLToPath(new URL("./preset.js", import.meta.url));

/**
 * An ignore file with no patterns, for `oxlint --ignore-path`: oxlint then reads it instead of the project's
 * .eslintignore, so only the preset's ignorePatterns leave files out.
 */
export const ignorePath = fileURLToPath(new URL("./ignore", import.meta.url));
