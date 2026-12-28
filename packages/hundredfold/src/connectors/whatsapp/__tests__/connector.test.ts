import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

// One level down, so that the folder holding the instance home is the test's own: without the guard it gets marked.
const testHome = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-whatsapp-identity-")), "instance");
fs.mkdirSync(testHome);
process.env.HUNDREDFOLD_HOME = testHome;

const mocks = vi.hoisted(() => {
  const eventOn = vi.fn();
  const useMultiFileAuthState = vi.fn(async (_authDir: string) => ({ state: {}, saveCreds: vi.fn() }));
  const socket = {
    ev: { on: eventOn },
    end: vi.fn().mockResolvedValue(undefined),
    sendMessage: vi.fn(),
    sendPresenceUpdate: vi.fn().mockResolvedValue(undefined),
    signalRepository: { lidMapping: { getPNForLID: vi.fn<(lid: string) => Promise<string | null>>() } },
  };
  return {
    socket,
    eventOn,
    useMultiFileAuthState,
    makeWASocket: vi.fn(() => socket),
    downloadMediaMessage: vi.fn(),
  };
});

vi.mock("@whiskeysockets/baileys", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  default: mocks.makeWASocket,
  Browsers: { macOS: vi.fn(() => ["macOS", "Chrome", "test"]) },
  DisconnectReason: { loggedOut: 401 },
  fetchLatestWaWebVersion: vi.fn().mockResolvedValue({ version: undefined }),
  useMultiFileAuthState: mocks.useMultiFileAuthState,
  downloadMediaMessage: mocks.downloadMediaMessage,
}));

vi.mock("../../../shared/logger.js", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    error: vi.fn(),
  },
}));

const { WhatsAppConnector } = await import("../index.js");
const { assessFileRead } = await import("../../../shared/file-read-policy.js");
const { CREDENTIAL_DIR_MARKER } = await import("../../../shared/credential-dir.js");
const { logger } = await import("../../../shared/logger.js");

describe("WhatsAppConnector identity", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("preserves legacy auth storage and isolates named default auth state", async () => {
    const legacy = new WhatsAppConnector({});
    const support = new WhatsAppConnector({ id: "whatsapp-support" });
    const operations = new WhatsAppConnector({ id: "whatsapp-operations" });

    await legacy.start();
    await support.start();
    await operations.start();

    const authRoot = path.join(testHome, ".whatsapp-auth");
    expect(mocks.useMultiFileAuthState.mock.calls.map(([authDir]) => authDir)).toEqual([
      authRoot,
      path.join(authRoot, "whatsapp-support"),
      path.join(authRoot, "whatsapp-operations"),
    ]);
    expect(fs.existsSync(authRoot)).toBe(true);
    expect(fs.existsSync(path.join(authRoot, "whatsapp-support"))).toBe(true);
    expect(fs.existsSync(path.join(authRoot, "whatsapp-operations"))).toBe(true);
  });

  it.each([
    ["is the instance home", () => testHome],
    ["holds the instance home", () => path.dirname(testHome)],
    ["is the user's home", () => os.homedir()],
  ])("refuses an authDir that %s, and marks nothing", (_what, authDirAt) => {
    // Never the real one: a missing guard would mark it, and everything under it would stop being readable.
    const userHome = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-whatsapp-user-"));
    const homedir = vi.spyOn(os, "homedir").mockReturnValue(userHome);
    onTestFinished(() => homedir.mockRestore());
    const authDir = authDirAt();
    expect(() => new WhatsAppConnector({ authDir })).toThrow("a folder of its own");
    expect(fs.existsSync(path.join(authDir, CREDENTIAL_DIR_MARKER))).toBe(false);
  });

  it.each([
    ["inside the instance home", () => path.join(testHome, "my-whatsapp-link")],
    ["outside it", () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-whatsapp-auth-")), "link")],
  ])("keeps a configured authDir %s out of file reads", (_where, authDirAt) => {
    const authDir = authDirAt();
    new WhatsAppConnector({ authDir });
    const creds = path.join(authDir, "creds.json");
    fs.writeFileSync(creds, "{}");
    expect(assessFileRead(creds, { hundredfoldHome: testHome }).allowed).toBe(false);
  });
});

describe("WhatsAppConnector messages", () => {
  it.each([
    ["written in the chat", { conversation: "Hello" }, "Hello"],
    ["written as a reply", { extendedTextMessage: { text: "Hello", contextInfo: {} } }, "Hello"],
    ["forwarded", { extendedTextMessage: { text: "Hello", contextInfo: { isForwarded: true } } }, undefined],
    ["forwarded with a picture", { imageMessage: { caption: "Hello", contextInfo: { isForwarded: true } } }, undefined],
  ])("says which words the sender typed in a message %s", async (_kind, message, typedText) => {
    mocks.eventOn.mockClear();
    const jid = "15550100@s.whatsapp.net";
    const connector = new WhatsAppConnector({ allowFrom: [jid], ignoreOldMessagesOnBoot: false });
    const handler = vi.fn();
    connector.onMessage(handler);
    await connector.start();
    const upsert = mocks.eventOn.mock.calls.find(([event]) => event === "messages.upsert")![1] as (batch: unknown) => unknown;

    await upsert({ type: "notify", messages: [{ key: { remoteJid: jid, fromMe: false, id: "m1" }, message }] });

    await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce());
    expect(handler.mock.calls[0]![0]).toMatchObject({ text: "Hello" });
    expect(handler.mock.calls[0]![0].typedText).toBe(typedText);
  });

  it("saves an attachment in the tmp directory under a generated name", async () => {
    mocks.eventOn.mockClear();
    mocks.downloadMediaMessage.mockResolvedValueOnce(Buffer.from("picture"));
    const jid = "15550100@s.whatsapp.net";
    const connector = new WhatsAppConnector({ allowFrom: [jid], ignoreOldMessagesOnBoot: false });
    const handler = vi.fn();
    connector.onMessage(handler);
    await connector.start();
    const upsert = mocks.eventOn.mock.calls.find(([event]) => event === "messages.upsert")![1] as (batch: unknown) => unknown;

    const key = { remoteJid: jid, fromMe: false, id: "a/../../m1" };
    await upsert({ type: "notify", messages: [{ key, message: { imageMessage: { caption: "Hello" } } }] });

    await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce());
    const [attachment] = handler.mock.calls[0]![0].attachments;
    expect(path.dirname(attachment.localPath)).toBe(path.join(testHome, "tmp"));
    expect(path.basename(attachment.localPath)).toMatch(/^wa-attachment-[0-9a-f-]{36}\.jpg$/);
    expect(attachment.name).toBe(path.basename(attachment.localPath));
    expect(fs.readFileSync(attachment.localPath, "utf-8")).toBe("picture");
  });
});

describe("WhatsAppConnector documents", () => {
  async function receive(documentMessage: Record<string, unknown>) {
    mocks.eventOn.mockClear();
    mocks.downloadMediaMessage.mockResolvedValueOnce(Buffer.from("contents"));
    const jid = "15550100@s.whatsapp.net";
    const connector = new WhatsAppConnector({ allowFrom: [jid], ignoreOldMessagesOnBoot: false });
    const handler = vi.fn();
    connector.onMessage(handler);
    await connector.start();
    const upsert = mocks.eventOn.mock.calls.find(([event]) => event === "messages.upsert")![1] as (batch: unknown) => unknown;

    await upsert({ type: "notify", messages: [{ key: { remoteJid: jid, fromMe: false, id: "d1" }, message: { documentMessage } }] });

    await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce());
    const [attachment] = handler.mock.calls[0]![0].attachments;
    expect(path.dirname(attachment.localPath)).toBe(path.join(testHome, "tmp"));
    expect(fs.readFileSync(attachment.localPath, "utf-8")).toBe("contents");
    return attachment;
  }

  it.each([
    ["a PDF", "report.pdf", "application/pdf", "application/pdf", "pdf"],
    ["a Word file", "notes.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "docx"],
    ["a type with parameters", "notes.txt", "text/plain; charset=utf-8", "text/plain", "txt"],
    ["an unlisted type", "tool.xyz", "application/x-example", "application/x-example", "bin"],
  ])("keeps the name and type of %s, and saves it with a matching extension", async (_kind, fileName, mimetype, mimeType, extension) => {
    const attachment = await receive({ fileName, mimetype });

    expect(attachment).toMatchObject({ name: fileName, mimeType });
    expect(path.basename(attachment.localPath)).toMatch(new RegExp(`^wa-attachment-[0-9a-f-]{36}\\.${extension}$`));
  });

  it.each([
    ["a file name that climbs out", { fileName: "../../evil.pdf", mimetype: "application/pdf" }, "pdf"],
    ["a type that climbs out", { fileName: "a.pdf", mimetype: "application/../../evil" }, "bin"],
    ["a type named like an object member", { fileName: "a", mimetype: "constructor" }, "bin"],
  ])("takes nothing for the path from %s", async (_kind, documentMessage, extension) => {
    const attachment = await receive(documentMessage);

    expect(path.basename(attachment.localPath)).toMatch(new RegExp(`^wa-attachment-[0-9a-f-]{36}\\.${extension}$`));
  });

  it("names a document WhatsApp gives no name or type after the saved file", async () => {
    const attachment = await receive({});

    expect(attachment).toMatchObject({ name: path.basename(attachment.localPath), mimeType: "application/octet-stream" });
    expect(attachment.localPath.endsWith(".bin")).toBe(true);
  });
});

describe("WhatsAppConnector: a sender addressed by linked ID", () => {
  const phone = "15550100@s.whatsapp.net";
  const lid = "990011223344@lid";
  const lookup = mocks.socket.signalRepository.lidMapping.getPNForLID;

  async function receive(allowFrom: string[], key: Record<string, unknown>) {
    vi.clearAllMocks();
    const connector = new WhatsAppConnector({ allowFrom, ignoreOldMessagesOnBoot: false });
    const onMessage = vi.fn();
    connector.onMessage(onMessage);
    await connector.start();
    const upsert = mocks.eventOn.mock.calls.find(([event]) => event === "messages.upsert")![1];
    await upsert({ type: "notify", messages: [{ key: { remoteJid: lid, id: "m1", ...key }, message: { conversation: "Hello" }, messageTimestamp: 1 }] });
    return onMessage;
  }

  it("is matched by the phone number that came with the message", async () => {
    const onMessage = await receive([phone], { remoteJidAlt: phone });
    expect(onMessage).toHaveBeenCalledTimes(1);
    expect(onMessage.mock.calls[0]![0].channel).toBe(lid);
  });

  it("is matched by the phone number the library has on record, whichever device it names", async () => {
    lookup.mockResolvedValueOnce("15550100:7@s.whatsapp.net");
    const onMessage = await receive([phone], {});
    expect(lookup).toHaveBeenCalledWith(lid);
    expect(onMessage).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["no number is known", () => lookup.mockResolvedValueOnce(null)],
    ["the lookup fails", () => lookup.mockRejectedValueOnce(new Error("store unreadable"))],
  ])("is refused, with a line saying why, when %s", async (_why, arrange) => {
    arrange();
    const onMessage = await receive([phone], {});
    expect(onMessage).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/no phone number.*allowFrom/));
  });

  it("is refused when its number is not on the list", async () => {
    const onMessage = await receive([phone], { remoteJidAlt: "15550199@s.whatsapp.net" });
    expect(onMessage).not.toHaveBeenCalled();
  });

  it("is let in by a list that names the linked ID itself", async () => {
    const onMessage = await receive([lid], {});
    expect(onMessage).toHaveBeenCalledTimes(1);
  });

  it("is refused without a lookup when there is no list", async () => {
    const onMessage = await receive([], { remoteJidAlt: phone });
    expect(onMessage).not.toHaveBeenCalled();
    expect(lookup).not.toHaveBeenCalled();
  });
});

describe("WhatsAppConnector health", () => {
  async function started() {
    vi.clearAllMocks();
    const connector = new WhatsAppConnector({});
    await connector.start();
    const update = mocks.eventOn.mock.calls.find(([event]) => event === "connection.update")![1];
    return { connector, update };
  }

  it("stops showing typing when the turn ends while it reconnects", async () => {
    vi.useFakeTimers();
    try {
      const { connector, update } = await started();
      update({ connection: "open" });
      await connector.setTypingStatus("15550100@s.whatsapp.net", undefined, "is thinking...");
      update({ connection: "close", lastDisconnect: { error: { output: { statusCode: 428 } } } });
      await connector.setTypingStatus("15550100@s.whatsapp.net", undefined, "");
      update({ connection: "open" });
      mocks.socket.sendPresenceUpdate.mockClear();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(mocks.socket.sendPresenceUpdate).not.toHaveBeenCalled();
      await connector.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops saying it is connected when the connection drops", async () => {
    vi.useFakeTimers();
    try {
      const { connector, update } = await started();
      update({ connection: "open" });
      expect(connector.getHealth().status).toBe("running");
      update({ connection: "close", lastDisconnect: { error: { output: { statusCode: 428 } } } });
      expect(connector.getHealth().status).toBe("stopped");
      await connector.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
