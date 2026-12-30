/** The mem0 adapter against the HTTP double (contracts/backend.md). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Mem0Backend } from "../backend/mem0.js";
import { MemoryBackendError } from "../backend/types.js";
import { KEY, startMem0Double, type Mem0Double } from "./mem0-double.js";

const SECRET = "the door code is 4421";
const GONE = "3f2b8c1e-9a4d-4e7f-b6c2-0d5a1e8f7b93";

let double: Mem0Double;
let backend: Mem0Backend;

beforeEach(async () => {
  double = await startMem0Double();
  backend = new Mem0Backend({ url: `${double.url}/`, apiKey: KEY });
});

afterEach(async () => {
  await double.stop();
  vi.restoreAllMocks();
});

const failureOf = async (call: Promise<unknown>): Promise<MemoryBackendError> => {
  const error = await call.then(() => null, (thrown: unknown) => thrown);
  expect(error).toBeInstanceOf(MemoryBackendError);
  return error as MemoryBackendError;
};

/** Everything an error could put into a log. */
const printed = (error: Error): string => `${error.message}\n${error.stack}\n${JSON.stringify(error)}\n${String(error.cause)}`;

describe("requests", () => {
  it("adds the text as it is, with the entry id, and never lets mem0 infer", async () => {
    const ref = await backend.put("ns:company", "mem_1", SECRET);
    expect(ref).toEqual(expect.any(String));
    expect(double.requests).toEqual([{
      method: "POST",
      path: "/memories",
      key: KEY,
      body: { messages: [{ role: "user", content: SECRET }], user_id: "ns:company", infer: false, metadata: { hf_id: "mem_1" } },
    }]);
  });

  it("replaces, searches and removes as the contract says", async () => {
    const ref = await backend.put("ns", "mem_1", "blue door");
    double.requests.length = 0;
    expect(await backend.replace(ref, "green door")).toBe(true);
    expect(await backend.search("ns", "green door", 24)).toEqual([{ ref, score: 1, entryId: "mem_1" }]);
    await backend.remove(ref);
    expect(double.requests).toEqual([
      { method: "PUT", path: `/memories/${ref}`, key: KEY, body: { text: "green door" } },
      { method: "POST", path: "/search", key: KEY, body: { query: "green door", filters: { user_id: "ns" }, top_k: 24 } },
      { method: "DELETE", path: `/memories/${ref}`, key: KEY, body: undefined },
    ]);
  });

  it("says false for a ref that is gone, and takes its removal as done", async () => {
    expect(await backend.replace(GONE, "text")).toBe(false);
    await expect(backend.remove(GONE)).resolves.toBeUndefined();
    expect(double.requests.map((request) => request.path)).toEqual([`/memories/${GONE}`, `/memories/${GONE}`]);
  });

  it.each(["mem_1", "41", "gone/../x", "", `${GONE}0`])("asks nothing about the ref %j, which is none of mem0's ids", async (ref) => {
    expect(await backend.replace(ref, "text")).toBe(false);
    await expect(backend.remove(ref)).resolves.toBeUndefined();
    expect(double.requests).toEqual([]);
  });
});

describe("check", () => {
  it("asks without the key, then with it", async () => {
    expect(await backend.check()).toEqual({ state: "ok" });
    expect(double.requests.map(({ method, path, key }) => ({ method, path, key }))).toEqual([
      { method: "GET", path: "/memories?user_id=hundredfold-check&top_k=1", key: undefined },
      { method: "GET", path: "/memories?user_id=hundredfold-check&top_k=1", key: KEY },
    ]);
  });

  it("answers open without sending the key at all", async () => {
    double.open = true;
    expect(await backend.check()).toMatchObject({ state: "open" });
    expect(double.requests.map((request) => request.key)).toEqual([undefined]);
  });

  it("answers unauthorised for a key the server refuses", async () => {
    double.key = "another-key-9876543210fedcba";
    const result = await backend.check();
    expect(result.state).toBe("unauthorised");
    expect(result.error).toBe("mem0 GET /memories answered 401");
  });

  it("answers down for a server error, a silent server and a stopped one", async () => {
    double.status = 500;
    expect(await backend.check()).toEqual({ state: "down", error: "mem0 GET /memories answered 500 without a key" });
    double.status = null;
    double.silent = true;
    const hurried = new Mem0Backend({ url: double.url, apiKey: KEY, deadline: () => AbortSignal.timeout(20) });
    expect(await hurried.check()).toEqual({ state: "down", error: "mem0 GET /memories could not be reached (timed out)" });
    await double.stop();
    expect(await backend.check()).toEqual({ state: "down", error: "mem0 GET /memories could not be reached (ECONNREFUSED)" });
  });

  it("follows no redirect, so the key goes to no other address", async () => {
    const other = await startMem0Double();
    const redirecting = new Mem0Backend({
      url: double.url,
      apiKey: KEY,
      fetch: (url, init) => {
        expect(init?.redirect).toBe("manual");
        return fetch(url, init);
      },
    });
    double.status = 307;
    expect((await redirecting.check()).state).toBe("down");
    expect(other.requests).toEqual([]);
    await other.stop();
  });
});

describe("failures", () => {
  it("gives each call ten seconds", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    await backend.check();
    expect(timeout.mock.calls).toEqual([[10_000], [10_000]]);
  });

  it.each([
    [401, "unauthorised"],
    [403, "unauthorised"],
    [500, "refused"],
    [502, "refused"],
    [400, "refused"],
  ] as const)("names a %s as %s, with nothing of the request or the answer", async (status, kind) => {
    double.status = status;
    for (const call of [
      () => backend.put("ns", "mem_1", SECRET),
      () => backend.replace(GONE, SECRET),
      () => backend.search("ns", SECRET, 3),
      () => backend.remove(GONE),
    ]) {
      const error = await failureOf(call());
      expect(error.kind).toBe(kind);
      expect(printed(error)).not.toContain(SECRET);
      expect(printed(error)).not.toContain(KEY);
    }
  });

  it("names no ref and no namespace either, since the status shows the message to whoever asks for it", async () => {
    double.status = 401;
    for (const call of [
      () => backend.put("hundredfold:0000:board:vault", "mem_1", SECRET),
      () => backend.replace(GONE, SECRET),
      () => backend.search("hundredfold:0000:board:vault", SECRET, 3),
      () => backend.remove(GONE),
    ]) {
      const { message } = await failureOf(call());
      expect(message).not.toContain(GONE);
      expect(message).not.toContain("vault");
      expect(message).not.toContain("mem_1");
    }
  });

  it("is unreachable when no answer comes, quoting nothing of the error underneath", async () => {
    // A key that cannot be a header value: fetch's own error quotes it.
    const bad = new Mem0Backend({ url: double.url, apiKey: `${KEY}\n${KEY}` });
    const error = await failureOf(bad.put("ns", "mem_1", SECRET));
    expect(error.kind).toBe("unreachable");
    expect(printed(error)).not.toContain(KEY);
    expect(printed(error)).not.toContain(SECRET);
  });

  it("refuses an answer it cannot read, without quoting it", async () => {
    const garbled = new Mem0Backend({ url: double.url, apiKey: KEY, fetch: async () => new Response(`${SECRET} <html>`) });
    for (const call of [() => garbled.put("ns", "mem_1", SECRET), () => garbled.search("ns", SECRET, 3)]) {
      const error = await failureOf(call());
      expect(error.kind).toBe("refused");
      expect(printed(error)).not.toContain(SECRET);
    }
  });
});
