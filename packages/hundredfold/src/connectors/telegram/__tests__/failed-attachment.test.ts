import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createTestHome } from "../../../sessions/__tests__/helpers/turn-parity-harness.js";
import { engineRunFor } from "../../../sessions/__tests__/helpers/connector-turn.js";
import type { IncomingMessage } from "../../../shared/types.js";

const handlers: Record<string, (msg: unknown) => Promise<void>> = {};

vi.mock("node-telegram-bot-api", () => ({
  default: vi.fn(function (this: any) {
    this.getMe = async () => ({ id: 999, username: "test_bot" });
    this.startPolling = () => {};
    this.on = (name: string, handler: (msg: unknown) => Promise<void>) => { handlers[name] = handler; };
    this.downloadFile = async (fileId: string, dir: string) => {
      if (fileId.startsWith("gone")) throw new Error("Failed to download file: HTTP 404");
      const file = path.join(dir, `${fileId}.jpg`);
      fs.writeFileSync(file, "file contents");
      return file;
    };
  }),
}));

createTestHome("hundredfold-telegram-failed-attachment-");
const { logger } = await import("../../../shared/logger.js");
const { TelegramConnector } = await import("../index.js");

/** What the connector hands the gateway for one message carrying `media`. */
async function receive(messageId: number, media: Record<string, unknown>): Promise<IncomingMessage> {
  const connector = new TelegramConnector({ botToken: "123456:ABC-DEF", ignoreOldMessagesOnBoot: false });
  const received: IncomingMessage[] = [];
  connector.onMessage((msg) => received.push(msg));
  await connector.start();
  await handlers.message!({
    message_id: messageId,
    date: Math.floor(Date.now() / 1000),
    chat: { id: 42, type: "private" },
    from: { id: 1, username: "sender" },
    caption: "compare these",
    ...media,
  });
  return received[0]!;
}

describe("Telegram attachment that fails to download", () => {
  it("is logged and named to the turn, while the other attachments still arrive", async () => {
    const warn = vi.spyOn(logger, "warn");
    const msg = await receive(1, {
      document: { file_id: "gone-doc", file_name: "report.csv", mime_type: "text/csv" },
      photo: [{ file_id: "picture" }],
    });

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"report.csv": Failed to download file: HTTP 404'));
    expect(msg.attachments).toHaveLength(1);

    const run = await engineRunFor(msg);
    expect(run.prompt).toContain("compare these");
    expect(run.prompt).toContain('the download failed: "report.csv"]');
    expect(run.typedText).toBe("compare these");
    expect(run.attachments).toHaveLength(1);
  }, 60_000);

  it("leaves the turn told the name of a file that did arrive, and none for one sent without", async () => {
    const msg = await receive(4, {
      document: { file_id: "kept-doc", file_name: "report.csv", mime_type: "text/csv" },
      photo: [{ file_id: "kept-picture" }],
    });

    const run = await engineRunFor(msg);
    const saved = path.basename(msg.attachments[0]!.localPath!);
    expect(run.prompt).toContain(`[Names the sender gave the attached files: "report.csv" (path ends in "${saved}")]`);
  }, 60_000);

  it("is described when Telegram gives it no name", async () => {
    const msg = await receive(2, { photo: [{ file_id: "gone-photo" }] });

    expect(msg.failedAttachments).toEqual(["unnamed photo"]);
  });

  it("is named once for an animation, which also arrives as a document", async () => {
    const file = { file_id: "gone-clip", file_name: "clip.mp4" };
    const msg = await receive(3, { animation: file, document: file });

    expect(msg.failedAttachments).toEqual(["clip.mp4"]);
  });
});
