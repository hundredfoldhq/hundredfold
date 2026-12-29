import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-slack-thread-wiring-"));

vi.mock("@slack/bolt", () => ({ App: vi.fn() }));

const { App } = await import("@slack/bolt");
const { createConnector } = await import("../server.js");
const { createSession } = await import("../../sessions/registry.js");

type Handler = (args: { event: Record<string, unknown> }) => Promise<void>;

/** A Slack connector as the gateway builds it at boot, over a thread the app has left no trace in. */
async function booted() {
  const handlers: Record<string, Handler> = {};
  vi.mocked(App).mockImplementationOnce(function () {
    return {
      client: {
        auth: { test: vi.fn().mockResolvedValue({ user_id: "UBOT" }) },
        conversations: {
          replies: vi.fn().mockResolvedValue({ messages: [{ user: "U2", text: "hello", ts: "1.0" }] }),
          info: vi.fn().mockResolvedValue({ channel: { name: "ops" } }),
        },
      },
      message: (handler: Handler) => { handlers.message = handler; },
      event: (name: string, handler: Handler) => { handlers[name] = handler; },
      start: async () => {},
    } as never;
  } as never);
  const connector = createConnector({
    id: "slack",
    type: "slack",
    config: { id: "slack", appToken: "xapp-test", botToken: "xoxb-test", ignoreOldMessagesOnBoot: false },
  });
  const received = vi.fn();
  connector.onMessage(received);
  await connector.start();
  return { handlers, received };
}

const reply = (thread_ts: string) => ({ channel: "C1", channel_type: "channel", user: "U1", ts: "5.0", thread_ts, text: "more" });

describe("a Slack thread after a restart", () => {
  it("is answered when the gateway still holds its session", async () => {
    createSession({ engine: "claude", source: "slack", sourceRef: "slack:C1:1.0", sessionKey: "slack:C1:1.0" });
    const { handlers, received } = await booted();
    await handlers.message!({ event: reply("1.0") });
    expect(received).toHaveBeenCalledTimes(1);
  });

  it("is left alone when it holds none", async () => {
    const { handlers, received } = await booted();
    await handlers.message!({ event: reply("2.0") });
    expect(received).not.toHaveBeenCalled();
  });
});
