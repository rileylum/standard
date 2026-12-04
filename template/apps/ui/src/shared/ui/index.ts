import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"

/** The kit: stateless view functions any feature's view can call. It imports no feature. */

/** A titled box: Card(h, { title, children }). */
export const Card = <M, C extends View.Children<M>>(h: Html.H<M>, options: {
  readonly title: string
  readonly children: C
}) =>
  h.section.class("card").children(
    h.h2(options.title),
    options.children
  )
