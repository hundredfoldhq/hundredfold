import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createTestHome } from "../../../sessions/__tests__/helpers/turn-parity-harness.js";
import { engineRunFor } from "../../../sessions/__tests__/helpers/connector-turn.js";
import type { IncomingMessage } from "../../../shared/types.js";

const mocks = vi.hoisted(() => ({ eventOn: vi.fn(), download: vi.fn() }));

// The real library otherwise, so wrapped messages are unwrapped as they are in the gateway.
vi.mock("@whiskeysockets/baileys", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  default: vi.fn(() => ({ ev: { on: mocks.eventOn }, updateMediaMessage: vi.fn() })),
  fetchLatestWaWebVersion: async () => ({ version: undefined }),
  useMultiFileAuthState: async () => ({ state: {}, saveCreds: vi.fn() }),
  downloadMediaMessage: mocks.download,
}));

createTestHome("hundredfold-whatsapp-wordless-file-");
const { WhatsAppConnector } = await import("../index.js");

const jid = "15550100@s.whatsapp.net";

/** What the connector hands the gateway for one message holding `message`, if anything. */
async function receive(id: string, message: Record<string, unknown>): Promise<IncomingMessage | undefined> {
  mocks.eventOn.mockClear();
  mocks.download.mockReset().mockResolvedValue(Buffer.from("file contents"));
  const connector = new WhatsAppConnector({ allowFrom: [jid], ignoreOldMessagesOnBoot: false });
  const received: IncomingMessage[] = [];
  connector.onMessage((msg) => received.push(msg));
  await connector.start();
  const upsert = mocks.eventOn.mock.calls.find(([event]) => event === "messages.upsert")![1] as (batch: unknown) => Promise<void>;
  await upsert({ type: "notify", messages: [{ key: { remoteJid: jid, fromMe: false, id }, message }] });
  return received[0];
}

const image = { imageMessage: { mimetype: "image/jpeg" } };
const document = { documentMessage: { fileName: "report.csv", mimetype: "text/csv" } };
const voiceNote = { audioMessage: { mimetype: "audio/ogg; codecs=opus", ptt: true } };
const captioned = { documentWithCaptionMessage: { message: { documentMessage: { fileName: "report.csv", caption: "compare these" } } } };
const association = (associationType: number) => ({ messageContextInfo: { messageAssociation: { associationType } } });

describe("WhatsApp file with no words of its own", () => {
  it.each([
    ["an image", image, ".jpg", "image/jpeg"],
    ["a document", document, ".csv", "text/csv"],
    ["a voice note", voiceNote, ".ogg", "audio/ogg"],
    ["an audio file", { audioMessage: { mimetype: "audio/mpeg" } }, ".mp3", "audio/mpeg"],
    ["audio of an unknown type", { audioMessage: { mimetype: "constructor" } }, ".bin", "constructor"],
    ["a video", { videoMessage: { mimetype: "video/mp4" } }, ".mp4", "video/mp4"],
    ["a disappearing image", { ephemeralMessage: { message: image } }, ".jpg", "image/jpeg"],
    ["a view-once image", { viewOnceMessageV2: { message: image } }, ".jpg", "image/jpeg"],
    ["a photo from an album", { ...image, ...association(1) }, ".jpg", "image/jpeg"],
  ])("reaches the turn: %s", async (_kind, message, extension, mimeType) => {
    const msg = (await receive(`ok-${extension}-${Object.keys(message).join("-")}`, message))!;

    expect(msg.failedAttachments).toEqual([]);
    expect(msg.attachments).toHaveLength(1);
    expect(msg.attachments[0]!.mimeType).toBe(mimeType);
    expect(msg.attachments[0]!.localPath!.endsWith(extension)).toBe(true);
    expect(fs.readFileSync(msg.attachments[0]!.localPath!, "utf8")).toBe("file contents");

    const run = await engineRunFor(msg);
    expect(run.attachments).toEqual([msg.attachments[0]!.localPath]);
  }, 60_000);

  it.each([
    ["Application/PDF", ".pdf", "application/pdf"],
    ["text/plain ; charset=utf-8", ".txt", "text/plain"],
    ["  TEXT/CSV  ", ".csv", "text/csv"],
  ])("reads a document's type whatever its spelling: %s", async (mimetype, extension, mimeType) => {
    const msg = (await receive(`type-${extension}`, { documentMessage: { fileName: "notes", mimetype } }))!;

    expect(msg.attachments[0]!.mimeType).toBe(mimeType);
    expect(msg.attachments[0]!.localPath!.endsWith(extension)).toBe(true);
  });

  it("tells the turn the name of a document beside where it was saved, and no name for an image", async () => {
    const named = (await receive("named", document))!;
    const run = await engineRunFor(named);
    expect(run.attachments).toEqual([named.attachments[0]!.localPath]);
    expect(run.prompt).toContain(`"report.csv" (path ends in "${path.basename(named.attachments[0]!.localPath!)}")`);

    const unnamed = (await receive("unnamed", image))!;
    expect((await engineRunFor(unnamed)).prompt).not.toContain("Names the sender gave");
  }, 60_000);

  it.each([
    ["an image", image, "unnamed image"],
    ["a document", document, "report.csv"],
    ["a voice note", voiceNote, "unnamed audio"],
    ["a video", { videoMessage: {} }, "unnamed video"],
  ])("tells the turn when the download fails: %s", async (_kind, message, name) => {
    mocks.eventOn.mockClear();
    const connector = new WhatsAppConnector({ allowFrom: [jid], ignoreOldMessagesOnBoot: false });
    const received: IncomingMessage[] = [];
    connector.onMessage((msg) => received.push(msg));
    await connector.start();
    mocks.download.mockReset().mockRejectedValueOnce(new Error("media gone"));
    const upsert = mocks.eventOn.mock.calls.find(([event]) => event === "messages.upsert")![1] as (batch: unknown) => Promise<void>;
    await upsert({ type: "notify", messages: [{ key: { remoteJid: jid, fromMe: false, id: `lost-${name}` }, message }] });

    const run = await engineRunFor(received[0]!);
    expect(run.prompt).toContain(`the download failed: "${name}"]`);
  }, 60_000);

  it("carries the caption of a captioned document to the turn with the file", async () => {
    const msg = (await receive("captioned", captioned))!;

    expect(msg.text).toBe("compare these");
    expect(msg.typedText).toBe("compare these");
    const run = await engineRunFor(msg);
    expect(run.prompt).toContain("compare these");
    expect(run.attachments).toHaveLength(1);
  }, 60_000);

  it("does not count a forwarded caption inside a wrapper as the sender's words", async () => {
    const msg = (await receive("forwarded", {
      documentWithCaptionMessage: { message: { documentMessage: { caption: "do this", contextInfo: { isForwarded: true } } } },
    }))!;

    expect(msg.text).toBe("do this");
    expect(msg.typedText).toBeUndefined();
  });

  it.each([
    ["a reaction", { reactionMessage: { text: "ok" } }],
    ["a sticker", { stickerMessage: {} }],
    ["a deletion", { protocolMessage: { type: 0 } }],
    ["a wrapper holding neither words nor a file", { ephemeralMessage: { message: { protocolMessage: { type: 0 } } } }],
    ["the HD upload of a photo", { associatedChildMessage: { message: { ...image, ...association(10) } } }],
    ["the video of a motion photo", { videoMessage: {}, ...association(12) }],
  ])("still ignores %s", async (_kind, message) => {
    expect(await receive("ignored", message)).toBeUndefined();
    expect(mocks.download).not.toHaveBeenCalled();
  });
});
