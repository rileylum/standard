import { fileURLToPath } from "node:url"

/** This package's folder, P/. */
export const packageDir = fileURLToPath(new URL("../../", import.meta.url)).replace(/\/$/, "")
/** The repo's fixtures folder. */
export const fixturesDir = fileURLToPath(new URL("../../../../fixtures/", import.meta.url)).replace(/\/$/, "")
