import type { WebhookInput, WireReply } from "../webhook-wire.js";
import { ownError } from "./own-error.js";

/** Run one member of the app's `webhooks` and put its reply in a form that can cross to the gateway. */

type Reply = { status?: unknown; headers?: unknown; body?: unknown };

function jsonOf(body: string): { json?: unknown } {
  try {
    return { json: JSON.parse(body) };
  } catch {
    return {};
  }
}

function headersOf(headers: unknown): Record<string, string> {
  if (headers === undefined) return {};
  if (typeof headers !== "object" || headers === null) throw new TypeError("returned headers that are not an object");
  return Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), String(value)]));
}

const withType = (headers: Record<string, string>, type: string) => ({ "content-type": type, ...headers });

function bodyOf(body: unknown, headers: Record<string, string>): Omit<WireReply, "status"> {
  if (body === undefined || body === null) return { headers, body: null };
  if (typeof body === "string") return { headers: withType(headers, "text/plain; charset=utf-8"), body };
  if (body instanceof Uint8Array) {
    const bytes = Buffer.from(body.buffer, body.byteOffset, body.byteLength);
    return { headers: withType(headers, "application/octet-stream"), body: bytes.toString("base64"), base64: true };
  }
  if (typeof body !== "object") throw new TypeError(`returned a ${typeof body} as the body; return a string, bytes or an object`);
  return { headers: withType(headers, "application/json"), body: JSON.stringify(body) };
}

/** Returning nothing answers 204. */
function wireReply(reply: unknown): WireReply {
  if (reply === undefined || reply === null) return { status: 204, headers: {}, body: null };
  if (typeof reply !== "object") throw new TypeError("returned a reply that is not an object");
  const { status = 200, headers, body } = reply as Reply;
  if (!Number.isInteger(status) || (status as number) < 200 || (status as number) > 599) throw new TypeError(`returned status ${String(status)}; a reply's status is 200 to 599`);
  return { status: status as number, ...bodyOf(body, headersOf(headers)) };
}

export async function runWebhook(webhooks: unknown, name: string, input: unknown, ctx: Record<string, unknown>): Promise<WireReply> {
  const members = (webhooks ?? {}) as Record<string, unknown>;
  const handler = Object.hasOwn(members, name) ? members[name] : undefined;
  if (typeof handler !== "function") throw ownError("not-found", `there is no webhook "${name}"`);
  const request = input as WebhookInput;
  return wireReply(await (handler as (req: unknown, ctx: unknown) => unknown).call(members, { ...request, ...jsonOf(request.body) }, ctx));
}
