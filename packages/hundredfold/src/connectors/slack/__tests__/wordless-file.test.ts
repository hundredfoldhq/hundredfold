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
    this.message = () => {};
    this.event = (name: string, handler: Handler) => { handlers[name] = handler; };
    this.start = async () => {};
  }),
}));

createTestHome("hundredfold-slack-wordless-file-");
const { SlackConnector } = await import("../index.js");

beforeAll(() => {
  vi.stubGlobal("fetch", async (url: string) =>
    url.endsWith("/gone.csv") ? new Response("", { status: 404 }) : new Response("file contents"),
  );
});

afterAll(() => {
  vi.unstubAllGlobals();
});

/** What the connector hands the gateway for a channel message that is a mention and nothing else, if anything. */
async function mention(ts: string, fileName?: string): Promise<IncomingMessage | undefined> {
  const connector = new SlackConnector({ appToken: "xapp-test", botToken: "xoxb-test", ignoreOldMessagesOnBoot: false });
  const received: IncomingMessage[] = [];
  connector.onMessage((msg) => received.push(msg));
  await connector.start();
  await handlers.app_mention!({
    event: {
      ts,
      user: "U1",
      channel: "C1",
      text: "<@UBOT>",
      ...(fileName ? { files: [{ name: fileName, url_private: `https://files.test/${fileName}`, mimetype: "text/csv" }] } : {}),
    },
  });
  return received[0];
}

describe("Slack bare mention in a channel", () => {
  it("hands its file to a turn", async () => {
    const msg = (await mention("1.1", "report.csv"))!;

    expect(msg.attachments.map((a) => a.name)).toEqual(["report.csv"]);
    expect([msg.text, msg.typedText]).toEqual(["", ""]);
    const run = await engineRunFor(msg);
    expect(run.attachments).toEqual([msg.attachments[0]!.localPath]);
  }, 60_000);

  it("tells the turn when the file's download fails", async () => {
    const run = await engineRunFor((await mention("2.2", "gone.csv"))!);

    expect(run.prompt).toContain('the download failed: "gone.csv"]');
  }, 60_000);

  it("is still ignored without a file", async () => {
    expect(await mention("3.3")).toBeUndefined();
  });
});
