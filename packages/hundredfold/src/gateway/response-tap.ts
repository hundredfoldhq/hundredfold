import type { ServerResponse } from "node:http";
import type { ResWithEncoding } from "./route-helpers.js";

/** A successful response on its way out: the body as written, if any, and whether it is JSON. */
export type SuccessTap = (body: Buffer | string | undefined, isJson: boolean) => Buffer | string | undefined;

/**
 * Run `tap` on the response when it ends in success, and send what it returns in place of the body. The body is held
 * uncompressed for it.
 */
export function tapSuccess(res: ServerResponse, tap: SuccessTap): void {
  (res as ResWithEncoding).__acceptEncoding = undefined;
  let status: number | undefined;
  let type = "";
  const writeHead = res.writeHead.bind(res) as (...args: unknown[]) => ServerResponse;
  res.writeHead = ((code: number, ...rest: unknown[]) => {
    status = code;
    const headers = rest.find((arg) => arg && typeof arg === "object") as Record<string, unknown> | undefined;
    const declared = headers ? Object.entries(headers).find(([name]) => name.toLowerCase() === "content-type")?.[1] : undefined;
    if (declared !== undefined) type = String(declared);
    return writeHead(code, ...rest);
  }) as typeof res.writeHead;
  const end = res.end.bind(res) as (...args: unknown[]) => ServerResponse;
  const succeeded = (): boolean => {
    const code = status ?? res.statusCode ?? 200;
    return code >= 200 && code < 300;
  };
  const isJson = (): boolean =>
    (type || String((typeof res.getHeader === "function" && res.getHeader("content-type")) || "")).includes("application/json");
  res.end = ((chunk?: unknown, ...rest: unknown[]) => {
    if (!succeeded()) return end(chunk, ...rest);
    const body = Buffer.isBuffer(chunk) || typeof chunk === "string" ? chunk : undefined;
    const sent = tap(body, isJson());
    return end(body === undefined ? chunk : sent, ...rest);
  }) as typeof res.end;
}
