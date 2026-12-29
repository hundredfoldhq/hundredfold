import { describe, it, expect, vi, beforeEach } from "vitest";
import type { IncomingMessage, Target } from "../../../shared/types.js";

// Mock @slack/bolt before importing connector. Only `chat.postMessage` is reached
// by the constructor and the send/reply paths under test.
const mockPostMessage = vi.fn().mockResolvedValue({ ts: "1.1" });

vi.mock("@slack/bolt", () => ({
  App: vi.fn(function (this: any) {
    this.client = { chat: { postMessage: mockPostMessage } };
  }),
}));

vi.mock("../../../shared/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() },
}));

// Import after mocks are set up
const { SlackConnector } = await import("../index.js");

const target: Target = { channel: "C1", thread: "9.9", messageTs: "9.9", replyContext: {} };

describe("SlackConnector delivery outcome", () => {
  let connector: InstanceType<typeof SlackConnector>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockPostMessage.mockResolvedValue({ ts: "1.1" });
    connector = new SlackConnector({ appToken: "xapp-test", botToken: "xoxb-test" });
  });

  it("rejects and reports unhealthy when sendMessage fails", async () => {
    mockPostMessage.mockRejectedValueOnce(new Error("channel_not_found"));
    await expect(connector.sendMessage(target, "hi")).rejects.toThrow("channel_not_found");
    const health = connector.getHealth();
    expect(health.status).toBe("error");
    expect(health.detail).toContain("channel_not_found");
  });

  it("clears the error once a later send succeeds", async () => {
    mockPostMessage.mockRejectedValueOnce(new Error("rate_limited"));
    await expect(connector.sendMessage(target, "hi")).rejects.toThrow();
    expect(connector.getHealth().status).toBe("error");

    await expect(connector.sendMessage(target, "hi again")).resolves.toBe("1.1");
    const health = connector.getHealth();
    expect(health.status).not.toBe("error");
    expect(health.detail).toBeUndefined();
  });

  it("rejects and reports unhealthy when replyMessage fails", async () => {
    mockPostMessage.mockRejectedValueOnce(new Error("thread_not_found"));
    await expect(connector.replyMessage(target, "hi")).rejects.toThrow("thread_not_found");
    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({ channel: "C1", thread_ts: "9.9" }));
    expect(connector.getHealth().status).toBe("error");
  });

  it("treats empty text as a no-op, not a failure", async () => {
    await expect(connector.sendMessage(target, "   ")).resolves.toBeUndefined();
    await expect(connector.replyMessage(target, "")).resolves.toBeUndefined();
    expect(mockPostMessage).not.toHaveBeenCalled();
    expect(connector.getHealth().status).not.toBe("error");
  });
});

describe("SlackConnector: which words the sender wrote", () => {
  type Handlers = Record<string, (args: { event: Record<string, unknown> }) => Promise<void>>;

  /** A started connector over a workspace whose every message reads "the original". */
  async function started() {
    const handlers: Handlers = {};
    const replies = vi.fn().mockResolvedValue({ messages: [{ text: "the original" }] });
    const app = {
      client: {
        chat: { postMessage: mockPostMessage },
        auth: { test: vi.fn().mockResolvedValue({ user_id: "UBOT" }) },
        conversations: { replies, history: replies, info: vi.fn().mockResolvedValue({ channel: { name: "ops" } }) },
      },
      message: (handler: Handlers[string]) => { handlers.message = handler; },
      event: (name: string, handler: Handlers[string]) => { handlers[name] = handler; },
      start: async () => {},
    };
    const { App } = await import("@slack/bolt");
    vi.mocked(App).mockImplementationOnce(function () { return app as never; } as never);
    const connector = new SlackConnector({ appToken: "xapp-test", botToken: "xoxb-test", ignoreOldMessagesOnBoot: false }, { hasSession: () => true });
    const seen: IncomingMessage[] = [];
    connector.onMessage((msg) => { seen.push(msg); });
    await connector.start();
    return { handlers, seen };
  }

  it("leaves out the thread's first message, quoted ahead of a reply", async () => {
    const { handlers, seen } = await started();
    await handlers.message!({ event: { channel: "C1", channel_type: "channel", user: "U1", ts: "2.0", thread_ts: "1.0", text: "my reply" } });
    expect(seen[0]!.text).toContain("the original");
    expect(seen[0]!.typedText).toBe("my reply");
  });

  it("is none of them for a reaction", async () => {
    const { handlers, seen } = await started();
    await handlers.reaction_added!({ event: { user: "U1", reaction: "eyes", event_ts: "3.0", item: { type: "message", channel: "C1", ts: "1.0" } } });
    expect(seen[0]!.text).toContain("the original");
    expect(seen[0]!.typedText).toBeUndefined();
  });
});
