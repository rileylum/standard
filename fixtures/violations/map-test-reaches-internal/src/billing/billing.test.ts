import { greeting } from "./internal.ts"

// A test that reaches past billing's index.ts into one of its internal files.
if (greeting("x") !== "hello x") {
  throw new Error("greeting changed")
}
