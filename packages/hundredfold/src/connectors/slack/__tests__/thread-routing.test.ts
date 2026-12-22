import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IncomingMessage, SlackConnectorConfig } from "../../../shared/types.js";

const logger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }));

vi.mock("@slack/bolt", () => ({ App: vi.fn() }));
vi.mock("../../../shared/logger.js", () => ({ logger }));

const { App } = await import("@slack/bolt");
const { SlackConnector } = await import("../index.js");

const BOT = "UBOT";

type Event = Record<string, unknown>;
type Handler = (args: { event: Event }) => Promise<void>;
type Entry = { user: string; text: string; ts: string };

/** A started connector over a workspace whose threads are `threads[rootTs]`, oldest first. */
async function started(options: { threads?: Record<string, Entry[]>; hasSession?: (key: string) => boolean; pageSize?: number } = {}) {
  const threads = options.threads ?? {};
  const handlers: Record<string, Handler> = {};
  const replies = vi.fn(async ({ ts, limit, cursor }: { ts: string; limit?: number; cursor?: string }) => {
    const all = threads[ts] ?? [];
    const from = Number(cursor ?? 0);
    const to = from + Math.min(limit ?? all.length, options.pageSize ?? all.length);
    return { messages: all.slice(from, to), response_metadata: { next_cursor: to < all.length ? String(to) : "" } };
  });
  const postMessage = vi.fn().mockResolvedValue({ ts: "9.0" });
  const app = {
    client: {
      chat: { postMessage },
      auth: { test: vi.fn().mockResolvedValue({ user_id: BOT }) },
      conversations: { replies, history: replies, info: vi.fn().mockResolvedValue({ channel: { name: "ops" } }) },
    },
    message: (handler: Handler) => { handlers.message = handler; },
    event: (name: string, handler: Handler) => { handlers[name] = handler; },
    start: async () => {},
  };
  vi.mocked(App).mockImplementationOnce(function () { return app as never; } as never);
  const config: SlackConnectorConfig = { appToken: "xapp-test", botToken: "xoxb-test", ignoreOldMessagesOnBoot: false };
  const connector = new SlackConnector(config, { hasSession: options.hasSession });
  const seen: IncomingMessage[] = [];
  connector.onMessage((msg) => { seen.push(msg); });
  await connector.start();
  return { connector, handlers, seen, replies, postMessage };
}

const threadEvent = (text: string, extra: Event = {}): Event =>
  ({ channel: "C1", channel_type: "channel", user: "U1", ts: "2.0", thread_ts: "1.0", text, ...extra });
/** What Slack sends as `app_mention` for the same message: no channel_type. */
const mentionEvent = ({ channel_type: _drop, ...event }: Event): Event => ({ ...event, type: "app_mention" });
const othersThread = { "1.0": [{ user: "U2", text: "anyone seen this?", ts: "1.0" }] };

beforeEach(() => { vi.clearAllMocks(); });

describe("SlackConnector: a mention inside a thread", () => {
  const event = threadEvent(`<@${BOT}> have a look`);

  it.each([
    ["the message event first", ["message", "app_mention"]],
    ["the mention event first", ["app_mention", "message"]],
  ])("is handled once, %s", async (_order, names) => {
    const { handlers, seen } = await started({ threads: othersThread });
    for (const name of names) await handlers[name]!({ event: name === "message" ? event : mentionEvent(event) });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ sessionKey: "slack:C1:1.0", typedText: "have a look" });
    expect(seen[0]!.text).toContain("anyone seen this?");
    expect(seen[0]!.text.endsWith("have a look")).toBe(true);
  });

  it("is handled once when both events are in flight together", async () => {
    const { handlers, seen } = await started({ threads: othersThread });
    await Promise.all([handlers.message!({ event }), handlers.app_mention!({ event: mentionEvent(event) })]);
    expect(seen).toHaveLength(1);
  });

  it("is still answered when it is nothing but the mention", async () => {
    const { handlers, seen } = await started({ threads: othersThread });
    const bare = threadEvent(`<@${BOT}>`);
    await handlers.app_mention!({ event: mentionEvent(bare) });
    await handlers.message!({ event: bare });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.text).toContain("anyone seen this?");
  });

  it("does not make two different replies one", async () => {
    const { handlers, seen } = await started({ threads: othersThread });
    await handlers.app_mention!({ event: mentionEvent(event) });
    await handlers.app_mention!({ event: mentionEvent(threadEvent(`<@${BOT}> and this`, { ts: "3.0" })) });
    expect(seen).toHaveLength(2);
  });
});

describe("SlackConnector: what a mention hands on", () => {
  it.each([
    ["the message event first", ["message", "app_mention"]],
    ["the mention event first", ["app_mention", "message"]],
  ])("is a command on its own, without the thread's first message, %s", async (_order, names) => {
    const { handlers, seen } = await started({ threads: othersThread });
    const event = threadEvent(`<@${BOT}> /new`);
    for (const name of names) await handlers[name]!({ event: name === "message" ? event : mentionEvent(event) });
    expect(seen.map((msg) => msg.text)).toEqual(["/new"]);
  });

  it("keeps the thread's first message when the words only start like a path", async () => {
    const { handlers, seen } = await started({ threads: othersThread });
    await handlers.app_mention!({ event: mentionEvent(threadEvent(`<@${BOT}> /var/log is filling up`)) });
    expect(seen[0]!.text).toContain("anyone seen this?");
  });

  it.each([
    ["in a thread", { thread_ts: "1.0" }],
    ["at the channel root", { thread_ts: undefined }],
  ])("keeps the other people it names, %s", async (_where, extra) => {
    const { handlers, seen } = await started({ threads: othersThread });
    await handlers.app_mention!({ event: mentionEvent(threadEvent(`<@${BOT}> assign this to <@U2>`, extra)) });
    expect(seen[0]!.typedText).toBe("assign this to <@U2>");
  });
});

describe("SlackConnector: an un-mentioned thread reply in a channel", () => {
  const reply = threadEvent("more on that", { ts: "5.0" });

  it("is left alone in a thread the app is no part of", async () => {
    const { handlers, seen } = await started({ threads: othersThread, hasSession: () => false });
    await handlers.message!({ event: reply });
    expect(seen).toEqual([]);
  });

  it.each([
    ["was mentioned there", { user: "U2", text: `asking <@${BOT}> too`, ts: "1.5" }],
    ["was mentioned there by a labelled mention", { user: "U2", text: `<@${BOT}|helper> hello`, ts: "1.5" }],
    ["posted there", { user: BOT, text: "on it", ts: "1.5" }],
  ])("is answered when the app %s", async (_why, entry) => {
    const { handlers, seen } = await started({ threads: { "1.0": [...othersThread["1.0"], entry] }, hasSession: () => false });
    await handlers.message!({ event: reply });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.typedText).toBe("more on that");
  });

  it("is answered when the app's part in the thread is past the first page of it", async () => {
    const entry = { user: BOT, text: "on it", ts: "1.5" };
    const { handlers, seen, replies } = await started({ threads: { "1.0": [...othersThread["1.0"], entry] }, pageSize: 1 });
    await handlers.message!({ event: reply });
    expect(seen).toHaveLength(1);
    expect(replies).toHaveBeenCalledWith(expect.objectContaining({ cursor: "1" }));
  });

  it("is answered when a session already exists for the thread", async () => {
    const hasSession = vi.fn((key: string) => key === "slack:C1:1.0");
    const { handlers, seen } = await started({ threads: othersThread, hasSession });
    await handlers.message!({ event: reply });
    expect(seen).toHaveLength(1);
    expect(hasSession).toHaveBeenCalledWith("slack:C1:1.0");
  });

  it("is left alone, with a line saying why, when the thread cannot be read", async () => {
    const { handlers, seen, replies } = await started({ hasSession: () => false });
    replies.mockRejectedValue(new Error("missing_scope"));
    await handlers.message!({ event: reply });
    expect(seen).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("missing_scope"));
  });

  it("is still answered in a direct message", async () => {
    const { handlers, seen } = await started({ hasSession: () => false });
    await handlers.message!({ event: threadEvent("still here", { channel: "D1", channel_type: "im" }) });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.sessionKey).toBe("slack:dm:U1");
  });
});

describe("SlackConnector: sending into a thread", () => {
  it("posts in the thread the target names", async () => {
    const { connector, postMessage } = await started();
    await connector.sendMessage({ channel: "C1", thread: "1.0" }, "done");
    expect(postMessage).toHaveBeenCalledWith({ channel: "C1", thread_ts: "1.0", text: "done" });
  });

  it("posts to the channel when the target names none", async () => {
    const { connector, postMessage } = await started();
    await connector.sendMessage({ channel: "C1", messageTs: "4.0" }, "done");
    expect(postMessage).toHaveBeenCalledWith({ channel: "C1", text: "done" });
  });
});
