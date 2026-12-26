import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import { connectorStub, createTestHome, testConfig } from "../../../sessions/__tests__/helpers/turn-parity-harness.js";
import { engineRunFor } from "../../../sessions/__tests__/helpers/connector-turn.js";
import type { IncomingMessage } from "../../../shared/types.js";

createTestHome("hundredfold-discord-failed-attachment-");
const { SessionManager } = await import("../../../sessions/manager.js");
const { TMP_DIR } = await import("../../../shared/paths.js");
const { logger } = await import("../../../shared/logger.js");
const { DiscordConnector } = await import("../index.js");

beforeAll(() => {
  fs.mkdirSync(TMP_DIR, { recursive: true });
  vi.stubGlobal("fetch", async (url: string) =>
    url.endsWith("/gone") ? new Response("", { status: 404 }) : new Response("file contents"),
  );
});

afterAll(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** What the connector hands the gateway for one message carrying `files`. */
async function receive(content: string, files: { name: string; url: string }[]): Promise<IncomingMessage> {
  const connector = new DiscordConnector({ botToken: "test-token" });
  const received: IncomingMessage[] = [];
  connector.onMessage((msg) => received.push(msg));
  await (connector as unknown as { handleMessage(message: unknown): Promise<void> }).handleMessage({
    id: "m1",
    content,
    createdTimestamp: Date.now() + 1_000,
    author: { bot: false, id: "u1", username: "sender" },
    channel: { id: "c1", isThread: () => false, isDMBased: () => true, isTextBased: () => true },
    guild: null,
    attachments: new Map(files.map((file, i) => [String(i), { ...file, contentType: "text/plain" }])),
  });
  return received[0]!;
}

describe("Discord attachment that fails to download", () => {
  it("is logged and named to the turn, while the other attachments still arrive", async () => {
    const warn = vi.spyOn(logger, "warn");
    const msg = await receive("compare these", [
      { name: "report.csv", url: "https://cdn.test/gone" },
      { name: "notes.txt", url: "https://cdn.test/ok" },
    ]);

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"report.csv": Failed to download attachment: 404'));
    expect(msg.attachments.map((a) => a.name)).toEqual(["notes.txt"]);

    const run = await engineRunFor(msg);
    expect(run.prompt).toContain("compare these");
    expect(run.prompt).toContain('the download failed: "report.csv"]');
    expect(run.prompt).toContain('[Names the sender gave the attached files: "notes.txt" (path ends in ');
    expect(run.typedText).toBe("compare these");
    expect(run.attachments).toEqual([expect.stringContaining("notes.txt")]);
  }, 60_000);

  it("leaves a command as the sender wrote it", async () => {
    const msg = await receive("/new", [{ name: "report.csv", url: "https://cdn.test/gone" }]);
    const connector = connectorStub();
    const manager = new SessionManager(testConfig(), new Map() as never, "attachment-boot");

    expect(await manager.route(msg, connector)).toBeUndefined();
    expect(connector.replies).toEqual(["Session reset. Starting fresh."]);
  });
});
