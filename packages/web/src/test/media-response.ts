/**
 * A successful gateway media response for tests: `body` served as `type`.
 *
 * Never `new Response(new Blob(...))` here. Under jsdom that `Blob` is jsdom's while `Response`
 * is Node's, which cannot read it: Node 22 throws, so the request fails, and Node 24 sends the
 * text "[object Blob]" as text/plain.
 */
export function mediaResponse(type: string, body = "x"): Response {
  return new Response(body, { status: 200, headers: { "content-type": type } })
}
