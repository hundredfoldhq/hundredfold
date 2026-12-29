/**
 * The mem0 backend (specs/017-memory-stores/contracts/backend.md). No retries here: the outbox retries. Every failure
 * is a `MemoryBackendError`, which carries no request, response body or key.
 */
import { MemoryBackendError, type MemoryBackend, type MemoryBackendState, type MemoryHit } from "./types.js";

const TIMEOUT_MS = 10_000;

/** The account the check asks for. No entry is ever written under it. */
const CHECK_USER = "hundredfold-check";

/** The shape of every id mem0 gives. It answers a `PUT` on any other with 502, not 404. */
const MEM0_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export interface Mem0Options {
  url: string;
  apiKey: string;
  fetch?: typeof fetch;
  /** The signal that ends a call that takes too long. A new one for each. */
  deadline?: () => AbortSignal;
}

type CheckResult = Awaited<ReturnType<MemoryBackend["check"]>>;

interface Call {
  method: "GET" | "POST" | "PUT" | "DELETE";
  /** As asked, and as an error names it: without the ref. */
  path: string;
  named?: string;
  body?: unknown;
  /** Whether to send the key. Only the first half of the check does not. */
  keyed?: boolean;
}

interface Answer {
  status: number;
  /** The parsed body of a 2xx answer that has one, else undefined. */
  body: unknown;
}

const succeeded = (status: number): boolean => status >= 200 && status < 300;

const isDenial = (status: number): boolean => status === 401 || status === 403;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** A connection error's code, such as `ECONNREFUSED`, or its kind. Never its message, which may quote a header. */
function reason(error: unknown): string {
  const cause = isObject(error) && isObject(error.cause) ? error.cause : error;
  const code = isObject(cause) ? cause.code : undefined;
  if (typeof code === "string" && /^[A-Z][A-Z0-9_]*$/.test(code)) return code;
  return isObject(error) && error.name === "TimeoutError" ? "timed out" : "no answer";
}

function failure(call: Call, status: number): MemoryBackendError {
  const kind = isDenial(status) ? "unauthorised" : "refused";
  return new MemoryBackendError(kind, `mem0 ${call.method} ${call.named ?? call.path} answered ${status}`);
}

/** The body of a 2xx answer. One that is not JSON is no answer a caller can use, and its text is not kept. */
async function bodyOf(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text === "") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function resultsOf(body: unknown): unknown[] | null {
  return isObject(body) && Array.isArray(body.results) ? body.results : null;
}

function hitOf(result: unknown): MemoryHit[] {
  if (!isObject(result) || typeof result.id !== "string") return [];
  const entryId = isObject(result.metadata) ? result.metadata.hf_id : undefined;
  const score = typeof result.score === "number" ? result.score : 0;
  return [{ ref: result.id, score, ...(typeof entryId === "string" ? { entryId } : {}) }];
}

export class Mem0Backend implements MemoryBackend {
  private readonly base: string;
  private readonly send: typeof fetch;
  private readonly deadline: () => AbortSignal;

  constructor(private readonly options: Mem0Options) {
    this.base = options.url.replace(/\/+$/, "");
    this.send = options.fetch ?? fetch;
    this.deadline = options.deadline ?? (() => AbortSignal.timeout(TIMEOUT_MS));
  }

  /** A redirect is answered as it is and never followed: the key goes to the configured address and nowhere else. */
  private async call(call: Call): Promise<Answer> {
    const { method, path, body, keyed = true } = call;
    try {
      const response = await this.send(`${this.base}${path}`, {
        method,
        redirect: "manual",
        signal: this.deadline(),
        headers: {
          ...(keyed ? { "X-API-Key": this.options.apiKey } : {}),
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (succeeded(response.status)) return { status: response.status, body: await bodyOf(response) };
      await response.body?.cancel();
      return { status: response.status, body: undefined };
    } catch (error) {
      throw new MemoryBackendError("unreachable", `mem0 ${method} ${call.named ?? path} could not be reached (${reason(error)})`);
    }
  }

  /** Without a key first: a server that answers is open, and is never sent the key or anything else. */
  async check(): Promise<CheckResult> {
    const probe: Call = { method: "GET", path: `/memories?user_id=${CHECK_USER}&top_k=1`, named: "/memories" };
    try {
      const bare = await this.call({ ...probe, keyed: false });
      if (succeeded(bare.status)) return { state: "open", error: "the backend answers without a key, so nothing is sent to it" };
      if (!isDenial(bare.status)) return { state: "down", error: `${failure(probe, bare.status).message} without a key` };
      const keyed = await this.call(probe);
      if (succeeded(keyed.status)) return { state: "ok" };
      const state: MemoryBackendState = isDenial(keyed.status) ? "unauthorised" : "down";
      return { state, error: failure(probe, keyed.status).message };
    } catch (error) {
      return { state: "down", error: error instanceof MemoryBackendError ? error.message : "the check failed" };
    }
  }

  /** `infer: false`: mem0 stores the text as it is given, and neither reads nor merges any other entry. */
  async put(namespace: string, entryId: string, text: string): Promise<string> {
    const call: Call = {
      method: "POST",
      path: "/memories",
      body: { messages: [{ role: "user", content: text }], user_id: namespace, infer: false, metadata: { hf_id: entryId } },
    };
    const answer = await this.call(call);
    if (!succeeded(answer.status)) throw failure(call, answer.status);
    const first = resultsOf(answer.body)?.[0];
    if (!isObject(first) || typeof first.id !== "string" || first.id === "") {
      throw new MemoryBackendError("refused", "mem0 POST /memories answered without an id");
    }
    return first.id;
  }

  async replace(ref: string, text: string): Promise<boolean> {
    if (!MEM0_ID.test(ref)) return false;
    const call: Call = { method: "PUT", path: `/memories/${encodeURIComponent(ref)}`, named: "/memories/{id}", body: { text } };
    const answer = await this.call(call);
    if (answer.status === 404) return false;
    if (!succeeded(answer.status)) throw failure(call, answer.status);
    return true;
  }

  async remove(ref: string): Promise<void> {
    if (!MEM0_ID.test(ref)) return;
    const call: Call = { method: "DELETE", path: `/memories/${encodeURIComponent(ref)}`, named: "/memories/{id}" };
    const answer = await this.call(call);
    if (answer.status !== 404 && !succeeded(answer.status)) throw failure(call, answer.status);
  }

  async search(namespace: string, query: string, limit: number): Promise<MemoryHit[]> {
    const call: Call = { method: "POST", path: "/search", body: { query, filters: { user_id: namespace }, top_k: limit } };
    const answer = await this.call(call);
    if (!succeeded(answer.status)) throw failure(call, answer.status);
    const results = resultsOf(answer.body);
    if (!results) throw new MemoryBackendError("refused", "mem0 POST /search answered without results");
    return results.flatMap(hitOf);
  }
}
