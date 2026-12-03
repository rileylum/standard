import { describe, expect, it } from "@effect/vitest"
import { Schema } from "effect"
import { HelloPayload, HelloSuccess } from "./index.ts"

describe("Hello's wire shape", () => {
  it.prop("a payload round-trips through its Schema", { payload: HelloPayload }, ({ payload }) => {
    const encoded = Schema.encodeSync(HelloPayload)(payload)
    expect(Schema.decodeUnknownSync(HelloPayload)(encoded)).toEqual(payload)
  })

  it.prop("a success round-trips through its Schema", { success: HelloSuccess }, ({ success }) => {
    const encoded = Schema.encodeSync(HelloSuccess)(success)
    expect(Schema.decodeUnknownSync(HelloSuccess)(encoded)).toEqual(success)
  })
})
