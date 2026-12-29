/**
 * A local HTTP double of the mem0 REST server, as far as the adapter uses it. It keeps every request as it arrived, so a
 * test can say exactly what was sent, and can be told to be open, to refuse the key, to fail or to say nothing.
 */
import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";

export const KEY = "test-key-0123456789abcdef";

export interface Request {
  method: string;
  path: string;
  key: string | undefined;
  body: unknown;
}

export interface Mem0Double {
  url: string;
  requests: Request[];
  copies: Map<string, { user: string; text: string; hfId: unknown }>;
  /** Auth off: every request is answered, with or without a key. */
  open: boolean;
  /** The key the server accepts. */
  key: string;
  /** Answer every request with this status instead. The body echoes what was sent, as an error page might. */
  status: number | null;
  /** Take the request and never answer. */
  silent: boolean;
  /** Requests other than the check's two. */
  sent(): Request[];
  stop(): Promise<void>;
  restart(): Promise<void>;
}

const isCheck = (request: Request): boolean => request.method === "GET" && request.path === "/memories?user_id=hundredfold-check&top_k=1";

interface Reply {
  status: number;
  body: unknown;
}

const missing: Reply = { status: 404, body: { detail: "Memory with id not found" } };

function add(double: Mem0Double, body: { messages: Array<{ content: string }>; user_id: string; metadata?: { hf_id?: string } }): Reply {
  const id = randomUUID();
  const text = body.messages[0]!.content;
  double.copies.set(id, { user: body.user_id, text, hfId: body.metadata?.hf_id });
  return { status: 200, body: { results: [{ id, memory: text, event: "ADD", role: "user" }] } };
}

/** Score is the share of the query's words a text holds. */
function search(double: Mem0Double, body: { query: string; filters: { user_id: string }; top_k: number }): Reply {
  const words = body.query.toLowerCase().split(/\s+/).filter(Boolean);
  const results = [...double.copies]
    .filter(([, copy]) => copy.user === body.filters.user_id)
    .map(([id, copy]) => ({
      id,
      memory: copy.text,
      score: words.filter((word) => copy.text.toLowerCase().includes(word)).length / Math.max(words.length, 1),
      metadata: { hf_id: copy.hfId },
    }))
    .filter((result) => result.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, body.top_k);
  return { status: 200, body: { results } };
}

function item(double: Mem0Double, request: Request): Reply {
  const id = decodeURIComponent(request.path.slice("/memories/".length));
  const copy = double.copies.get(id);
  if (!copy) return missing;
  if (request.method === "DELETE") double.copies.delete(id);
  else copy.text = (request.body as { text: string }).text;
  return { status: 200, body: { message: "done" } };
}

function answer(double: Mem0Double, request: Request): Reply {
  if (double.status !== null) return { status: double.status, body: { detail: `failed on ${JSON.stringify(request.body)} with ${request.key}` } };
  if (!double.open && request.key !== double.key) return { status: 401, body: { detail: `Invalid API key ${request.key}` } };
  if (isCheck(request)) return { status: 200, body: { results: [] } };
  if (request.method === "POST" && request.path === "/memories") return add(double, request.body as Parameters<typeof add>[1]);
  if (request.method === "POST" && request.path === "/search") return search(double, request.body as Parameters<typeof search>[1]);
  if (request.path.startsWith("/memories/")) return item(double, request);
  return missing;
}

/** `copies` is what the server holds: a double given another's is the same server at a new address. */
export async function startMem0Double(copies: Mem0Double["copies"] = new Map()): Promise<Mem0Double> {
  let server: http.Server;
  let port = 0;
  const listen = async (): Promise<void> => {
    server = http.createServer((incoming, response) => {
      const chunks: Buffer[] = [];
      incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
      incoming.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        const request: Request = {
          method: incoming.method!,
          path: incoming.url!,
          key: incoming.headers["x-api-key"] as string | undefined,
          body: text === "" ? undefined : JSON.parse(text),
        };
        double.requests.push(request);
        if (double.silent) return;
        const reply = answer(double, request);
        // No keep-alive: a stopped double must refuse the next call, not leave it on an old connection.
        response.writeHead(reply.status, { "Content-Type": "application/json", Connection: "close" });
        response.end(JSON.stringify(reply.body));
      });
    });
    await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;
  };
  const double: Mem0Double = {
    url: "",
    requests: [],
    copies,
    open: false,
    key: KEY,
    status: null,
    silent: false,
    sent: () => double.requests.filter((request) => !isCheck(request)),
    stop: () => new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
    restart: listen,
  };
  await listen();
  double.url = `http://127.0.0.1:${port}`;
  return double;
}
