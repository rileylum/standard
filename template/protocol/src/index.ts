import { Schema } from "effect"
import { Rpc, RpcGroup } from "effect/rpc"

/** What Hello takes: the name to greet. */
export const HelloPayload = Schema.Struct({ name: Schema.String })

/** What Hello answers. */
export const HelloSuccess = Schema.Struct({ greeting: Schema.String })

/** Greets a name. The server handles it; the UI calls it. */
export const Hello = Rpc.make("Hello", { payload: HelloPayload, success: HelloSuccess })

/** Every RPC the server answers, shared by both apps so the wire shape is declared once. */
export class HelloRpcs extends RpcGroup.make(Hello) {}
