import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestHome } from "../../../sessions/__tests__/helpers/turn-parity-harness.js";
import { engineRunFor } from "../../../sessions/__tests__/helpers/connector-turn.js";
import type { IncomingMessage } from "../../../shared/types.js";

type Handler = (args: { event: Record<string, unknown> }) => Promise<void>;
const handlers: Record<string, Handler> = {};

vi.mock("@slack/bolt", () => ({
  App: vi.fn(function (this: any) {
    this.client = {
      token: "xoxb-test",
      auth: { test: async () => ({ user_id: "UBOT" }) },
      conversations: { info: async () => ({ channel: { name: "ops" } }) },
    };
    this.message = (handler: Handler) => { handlers.message = handler; };
    this.event = () => {};
    this.start = async () => {};
  }),
}));

createTestHome("hundredfold-slack-failed-attachment-");
const { logger } = await import("../../../shared/logger.js");
const { SlackConnector } = await import("../index.js");

beforeAll(() => {
  vi.stubGlobal("fetch", async (url: string) =>
    url.endsWith("/gone.csv") ? new Response("", { status: 404 }) : new Response("file contents"),
  );
});

afterAll(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** What the connector hands the gateway for one direct message carrying `files`. */
async function receive(ts: string, files: { name?: string; url_private: string }[]): Promise<IncomingMessage> {
  const connector = new SlackConnector({ appToken: "xapp-test", botToken: "xoxb-test", ignoreOldMessagesOnBoot: false });
  const received: IncomingMessage[] = [];
  connector.onMessage((msg) => received.push(msg));
  await connector.start();
  await handlers.message!({
    event: {
      ts,
      user: "U1",
      channel: "D1",
      channel_type: "im",
      text: "compare these",
      files: files.map((file) => ({ ...file, mimetype: "text/csv" })),
    },
  });
  return received[0]!;
}

describe("Slack attachment that fails to download", () => {
  it("is logged and named to the turn, while the other attachments still arrive", async () => {
    const warn = vi.spyOn(logger, "warn");
    const msg = await receive("1.1", [
      { name: "report.csv", url_private: "https://files.test/gone.csv" },
      { name: "notes.csv", url_private: "https://files.test/notes.csv" },
    ]);

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"report.csv": Failed to download attachment: 404'));
    expect(msg.attachments.map((a) => a.name)).toEqual(["notes.csv"]);

    const run = await engineRunFor(msg);
    expect(run.prompt).toContain("compare these");
    expect(run.prompt).toContain('the download failed: "report.csv"]');
    expect(run.typedText).toBe("compare these");
    expect(run.attachments).toHaveLength(1);
  }, 60_000);

  it("is described when Slack gives it no name", async () => {
    const msg = await receive("2.2", [{ url_private: "https://files.test/gone.csv" }]);

    expect(msg.failedAttachments).toEqual(["unnamed file"]);
  });
});
