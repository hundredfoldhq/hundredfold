import { describe, it, expect, beforeAll, vi } from "vitest";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import type { HundredfoldConfig } from "../../shared/config-types.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-titles-"));
process.env.HUNDREDFOLD_HOME = tmp;
const dbModule = await import("../../shared/db.js");

type Reg = typeof import("../registry.js");
type Gen = typeof import("../title-generation.js");
let reg: Reg;
let gen: Gen;

beforeAll(async () => {
  reg = await import("../registry.js");
  gen = await import("../title-generation.js");
  dbModule.initDb();
});

const FIRST = "hey so i have been thinking, our nightly backup job fails on the first of the month and nobody knows why, can you dig into the cron logs and tell me what is going on";
const TITLE = "Nightly backup fails on the 1st of the month";

function config(titles?: unknown): HundredfoldConfig {
  return { sessions: titles === undefined ? undefined : { titles }, engines: { default: "claude", claude: {} } } as unknown as HundredfoldConfig;
}

function chat() {
  return reg.createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, prompt: FIRST });
}

function claudeReply(text: string, status = 200) {
  return vi.fn(async () => new Response(JSON.stringify({ content: [{ type: "text", text }] }), { status }));
}

function openrouterReply(text: string, status = 200) {
  return vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), { status }));
}

const claudeDeps = (fetchImpl: ReturnType<typeof vi.fn>) => ({ fetch: fetchImpl as unknown as typeof fetch, env: { ANTHROPIC_API_KEY: "key-from-env" } as NodeJS.ProcessEnv });

describe("cleanGeneratedTitle", () => {
  it("keeps the first line, drops quoting and markdown, and caps the length", () => {
    expect(gen.cleanGeneratedTitle('"Backup job fails monthly."\nsecond line')).toBe("Backup job fails monthly");
    expect(gen.cleanGeneratedTitle("Title: **Fix login**")).toBe("Fix login");
    const long = gen.cleanGeneratedTitle("word ".repeat(40))!;
    expect(long.length).toBeLessThanOrEqual(gen.TITLE_MAX_CHARS);
    expect(long.endsWith("…")).toBe(true);
    expect(gen.cleanGeneratedTitle("   \n ")).toBeUndefined();
    expect(gen.cleanGeneratedTitle(42)).toBeUndefined();
  });
});

describe("resolveTitleConfig", () => {
  it("defaults to Claude Haiku, switches by config, and reads off or an unknown provider as off", () => {
    expect(gen.resolveTitleConfig(config())).toMatchObject({ provider: "claude", model: gen.DEFAULT_CLAUDE_TITLE_MODEL });
    expect(gen.resolveTitleConfig(config({ provider: "openrouter" }))).toMatchObject({ provider: "openrouter", model: gen.DEFAULT_OPENROUTER_TITLE_MODEL });
    expect(gen.resolveTitleConfig(config({ provider: "openrouter", model: "meta/small", timeoutMs: 10 }))).toMatchObject({ model: "meta/small", timeoutMs: 1000 });
    expect(gen.resolveTitleConfig(config({ provider: "off" }))).toBeUndefined();
    expect(gen.resolveTitleConfig(config({ provider: "nonsense" }))).toBeUndefined();
  });
});

describe("requestSessionTitle: the provider is chosen by config", () => {
  it("asks Anthropic with the API key from the environment when provider is claude", async () => {
    const fetchImpl = claudeReply(TITLE);
    const title = await gen.requestSessionTitle(config({ provider: "claude" }), FIRST, claudeDeps(fetchImpl));
    expect(title).toBe(TITLE);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    const headers = init.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe("key-from-env");
    expect(headers["anthropic-version"]).toBe("2023-06-01");
    expect(Object.keys(headers).map((name) => name.toLowerCase())).not.toContain("authorization");
    expect(Object.keys(headers).map((name) => name.toLowerCase())).not.toContain("anthropic-beta");
  });

  it("sends a body the Haiku models accept: the default model id, no sampling parameters, thinking off, room for the title", async () => {
    const claude = claudeReply(TITLE);
    await gen.requestSessionTitle(config({ provider: "claude" }), FIRST, claudeDeps(claude));
    const body = JSON.parse(((claude.mock.calls[0] as unknown as [string, RequestInit])[1]).body as string);
    expect(body.model).toBe("claude-haiku-5-5");
    expect(body).not.toHaveProperty("temperature");
    expect(body).not.toHaveProperty("top_p");
    expect(body).not.toHaveProperty("top_k");
    expect(body.thinking).toEqual({ type: "disabled" });
    expect(body.max_tokens).toBeGreaterThanOrEqual(256);
    expect(body.messages).toEqual([{ role: "user", content: FIRST }]);

    const router = openrouterReply(TITLE);
    await gen.requestSessionTitle(config({ provider: "openrouter" }), FIRST, { fetch: router as unknown as typeof fetch, openrouterKey: () => "k" });
    const routed = JSON.parse(((router.mock.calls[0] as unknown as [string, RequestInit])[1]).body as string);
    expect(routed.model).toBe("anthropic/claude-haiku-5.5");
    expect(routed).not.toHaveProperty("temperature");
    expect(routed.max_tokens).toBeGreaterThanOrEqual(256);
  });

  it("never sends the Claude login's OAuth token: with no ANTHROPIC_API_KEY nothing is requested", async () => {
    const fetchImpl = claudeReply(TITLE);
    expect(await gen.requestSessionTitle(config({ provider: "claude" }), FIRST, { fetch: fetchImpl as unknown as typeof fetch, env: {} })).toBeUndefined();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("asks OpenRouter with the stored key when provider is openrouter, with no code change", async () => {
    const fetchImpl = openrouterReply(TITLE);
    const title = await gen.requestSessionTitle(config({ provider: "openrouter", model: "vendor/small-model" }), FIRST, {
      fetch: fetchImpl as unknown as typeof fetch, openrouterKey: () => "key-from-store",
    });
    expect(title).toBe(TITLE);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer key-from-store");
    expect(JSON.parse(init.body as string).model).toBe("vendor/small-model");
  });

  it("makes no request without a credential, and none when titles are off", async () => {
    const fetchImpl = claudeReply(TITLE);
    expect(await gen.requestSessionTitle(config({ provider: "claude" }), FIRST, { fetch: fetchImpl as unknown as typeof fetch, env: {} })).toBeUndefined();
    expect(await gen.requestSessionTitle(config({ provider: "openrouter" }), FIRST, { fetch: fetchImpl as unknown as typeof fetch, openrouterKey: () => undefined })).toBeUndefined();
    expect(await gen.requestSessionTitle(config({ provider: "off" }), FIRST, claudeDeps(fetchImpl))).toBeUndefined();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("startTitleGeneration: the fallback path keeps the first-message name", () => {
  async function run(titles: unknown, deps: Parameters<Gen["startTitleGeneration"]>[0]["deps"]) {
    const session = chat();
    const emit = vi.fn();
    await gen.startTitleGeneration({ session, firstMessage: FIRST, getConfig: () => config(titles), emit, deps });
    return { session, emit, after: reg.getSession(session.id)! };
  }

  it("applies the generated title, marks it generated and tells the dashboard", async () => {
    const { session, emit, after } = await run({ provider: "claude" }, claudeDeps(claudeReply(TITLE)));
    expect(session.title).toMatch(/^#\d+ - hey so i have been thinking/);
    expect(after.title).toBe(TITLE);
    expect(after.titleSource).toBe("generated");
    expect(emit).toHaveBeenCalledWith("session:updated", { sessionId: session.id });
  });

  it("keeps the cut title when the provider answers an error", async () => {
    const { session, emit, after } = await run({ provider: "claude" }, claudeDeps(claudeReply("rate limited", 429)));
    expect(after.title).toBe(session.title);
    expect(after.titleSource).toBeNull();
    expect(emit).not.toHaveBeenCalled();
  });

  it("keeps the cut title when the network fails", async () => {
    const failing = vi.fn(async () => { throw new TypeError("fetch failed"); });
    const { session, after } = await run({ provider: "openrouter" }, { fetch: failing as unknown as typeof fetch, openrouterKey: () => "k" });
    expect(after.title).toBe(session.title);
  });

  it("keeps the cut title on a timeout", async () => {
    const hanging = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    }));
    const { session, after } = await run({ provider: "claude", timeoutMs: 1000 }, claudeDeps(hanging as unknown as ReturnType<typeof vi.fn>));
    expect(after.title).toBe(session.title);
  });

  it("keeps the cut title when no provider is usable, and when the answer is empty", async () => {
    const off = await run({ provider: "off" }, claudeDeps(claudeReply(TITLE)));
    expect(off.after.title).toBe(off.session.title);
    const empty = await run({ provider: "claude" }, claudeDeps(claudeReply("   ")));
    expect(empty.after.title).toBe(empty.session.title);
    const noKey = await run({ provider: "claude" }, { fetch: claudeReply(TITLE) as unknown as typeof fetch, env: {} });
    expect(noKey.after.title).toBe(noKey.session.title);
  });

  it("returns before the model has answered: the first reply never waits on it", async () => {
    const session = chat();
    let release: (response: Response) => void = () => {};
    const slow = vi.fn(() => new Promise<Response>((resolve) => { release = resolve; }));
    const pending = gen.startTitleGeneration({ session, firstMessage: FIRST, getConfig: () => config({ provider: "claude" }), emit: vi.fn(), deps: claudeDeps(slow as unknown as ReturnType<typeof vi.fn>) });
    await vi.waitFor(() => expect(slow).toHaveBeenCalled());
    expect(reg.getSession(session.id)!.title).toBe(session.title);
    release(new Response(JSON.stringify({ content: [{ type: "text", text: TITLE }] })));
    await pending;
    expect(reg.getSession(session.id)!.title).toBe(TITLE);
  });
});

describe("a name somebody chose always wins", () => {
  it("a rename while the model is thinking is not overwritten", async () => {
    const session = chat();
    let release: (response: Response) => void = () => {};
    const slow = vi.fn(() => new Promise<Response>((resolve) => { release = resolve; }));
    const emit = vi.fn();
    const pending = gen.startTitleGeneration({ session, firstMessage: FIRST, getConfig: () => config({ provider: "claude" }), emit, deps: claudeDeps(slow as unknown as ReturnType<typeof vi.fn>) });
    await vi.waitFor(() => expect(slow).toHaveBeenCalled());
    reg.updateSession(session.id, { title: "My own name" });
    release(new Response(JSON.stringify({ content: [{ type: "text", text: TITLE }] })));
    await pending;
    const after = reg.getSession(session.id)!;
    expect(after.title).toBe("My own name");
    expect(after.titleSource).toBe("manual");
    expect(emit).not.toHaveBeenCalled();
  });

  it("a renamed chat is not asked about again, and a generated one is named once", async () => {
    const renamed = reg.updateSession(chat().id, { title: "Chosen" })!;
    const fetchImpl = claudeReply(TITLE);
    await gen.startTitleGeneration({ session: renamed, firstMessage: FIRST, getConfig: () => config({ provider: "claude" }), emit: vi.fn(), deps: claudeDeps(fetchImpl) });
    expect(fetchImpl).not.toHaveBeenCalled();

    const session = chat();
    const first = claudeReply(TITLE);
    await gen.startTitleGeneration({ session, firstMessage: FIRST, getConfig: () => config({ provider: "claude" }), emit: vi.fn(), deps: claudeDeps(first) });
    const second = claudeReply("Something else entirely");
    await gen.startTitleGeneration({ session: reg.getSession(session.id)!, firstMessage: "next message", getConfig: () => config({ provider: "claude" }), emit: vi.fn(), deps: claudeDeps(second) });
    expect(second).not.toHaveBeenCalled();
    expect(reg.getSession(session.id)!.title).toBe(TITLE);
  });

  it("a chat renamed to exactly the title it was created with stays manual and is not overwritten", () => {
    const session = chat();
    reg.updateSession(session.id, { title: session.title! });
    expect(reg.getSession(session.id)!.titleSource).toBe("manual");
    expect(reg.applyGeneratedTitle(session.id, session.title!, "Generated")).toBeUndefined();
    expect(reg.getSession(session.id)!.title).toBe(session.title);
  });

  it("applyGeneratedTitle writes nothing once the title has moved", () => {
    const session = chat();
    reg.updateSession(session.id, { title: "Chosen" });
    expect(reg.applyGeneratedTitle(session.id, session.title!, "Generated")).toBeUndefined();
    expect(reg.getSession(session.id)!.title).toBe("Chosen");
  });
});

describe("a generated title creates no session", () => {
  it("leaves the session count as it was", async () => {
    const session = chat();
    const count = () => (dbModule.initDb().prepare("SELECT COUNT(*) AS n FROM sessions").get() as { n: number }).n;
    const before = count();
    await gen.startTitleGeneration({ session, firstMessage: FIRST, getConfig: () => config({ provider: "claude" }), emit: vi.fn(), deps: claudeDeps(claudeReply(TITLE)) });
    expect(count()).toBe(before);
  });
});
