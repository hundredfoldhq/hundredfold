import { describe, expect, it, vi } from "vitest";
import { createTestHome } from "../../../sessions/__tests__/helpers/turn-parity-harness.js";
import { engineRunFor } from "../../../sessions/__tests__/helpers/connector-turn.js";
import type { IncomingMessage } from "../../../shared/types.js";

const mocks = vi.hoisted(() => {
  const eventOn = vi.fn();
  return { eventOn, download: vi.fn() };
});

vi.mock("@whiskeysockets/baileys", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  default: vi.fn(() => ({ ev: { on: mocks.eventOn }, updateMediaMessage: vi.fn() })),
  Browsers: { macOS: () => ["macOS", "Chrome", "test"] },
  DisconnectReason: { loggedOut: 401 },
  fetchLatestWaWebVersion: async () => ({ version: undefined }),
  useMultiFileAuthState: async () => ({ state: {}, saveCreds: vi.fn() }),
  downloadMediaMessage: mocks.download,
}));

createTestHome("hundredfold-whatsapp-failed-attachment-");
const { logger } = await import("../../../shared/logger.js");
const { WhatsAppConnector } = await import("../index.js");

const jid = "15550100@s.whatsapp.net";

/** What the connector hands the gateway for one message holding `message`. */
async function receive(id: string, message: Record<string, unknown>): Promise<IncomingMessage> {
  mocks.eventOn.mockClear();
  const connector = new WhatsAppConnector({ allowFrom: [jid], ignoreOldMessagesOnBoot: false });
  const received: IncomingMessage[] = [];
  connector.onMessage((msg) => received.push(msg));
  await connector.start();
  const upsert = mocks.eventOn.mock.calls.find(([event]) => event === "messages.upsert")![1] as (batch: unknown) => Promise<void>;
  await upsert({ type: "notify", messages: [{ key: { remoteJid: jid, fromMe: false, id }, message }] });
  return received[0]!;
}

const report = { documentMessage: { fileName: "report.csv", caption: "compare these" } };

describe("WhatsApp attachment that fails to download", () => {
  it("is logged and named to the turn", async () => {
    mocks.download.mockRejectedValueOnce(new Error("media gone"));
    const warn = vi.spyOn(logger, "warn");
    const msg = await receive("m1", report);

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"report.csv": media gone'));
    expect(msg.attachments).toEqual([]);

    const run = await engineRunFor(msg);
    expect(run.prompt).toContain("compare these");
    expect(run.prompt).toContain('the download failed: "report.csv"]');
    expect(run.typedText).toBe("compare these");
  }, 60_000);

  it("is described when WhatsApp gives it no name, and a later one still arrives", async () => {
    mocks.download.mockRejectedValueOnce(new Error("media gone")).mockResolvedValueOnce(Buffer.from("picture"));
    const lost = await receive("m2", { imageMessage: { caption: "first" } });
    const kept = await receive("m3", { imageMessage: { caption: "second" } });

    expect(lost.failedAttachments).toEqual(["unnamed image"]);
    expect(kept.failedAttachments).toEqual([]);
    expect(kept.attachments).toHaveLength(1);
  });
});
