import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { downloadAttachment } from "../format.js";

/**
 * An engine is shown only an attachment's path, and each turn removes its own downloads. So two attachments
 * with one name (every pasted screenshot is `image.png`) need separate paths that still carry the name.
 */

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-discord-download-"));
  vi.stubGlobal("fetch", async (url: string) => new Response(`contents of ${url}`));
});

afterEach(() => {
  vi.unstubAllGlobals();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("Discord downloadAttachment", () => {
  it("gives two attachments of one name their own paths, so removing one leaves the other", async () => {
    const [first, second] = await Promise.all([
      downloadAttachment("https://cdn.test/1", dir, "image.png"),
      downloadAttachment("https://cdn.test/2", dir, "image.png"),
    ]);

    expect(first).not.toBe(second);
    expect(fs.readFileSync(first, "utf8")).toBe("contents of https://cdn.test/1");
    expect(fs.readFileSync(second, "utf8")).toBe("contents of https://cdn.test/2");

    fs.rmSync(first);
    expect(fs.readFileSync(second, "utf8")).toBe("contents of https://cdn.test/2");
  });

  it("keeps the original name at the end of the path", async () => {
    const saved = await downloadAttachment("https://cdn.test/1", dir, "quarterly report.csv");

    expect(path.dirname(saved)).toBe(dir);
    expect(path.basename(saved)).toMatch(/^[0-9a-f-]{36}-quarterly report\.csv$/);
  });

  it("keeps a name carrying a path inside the download directory", async () => {
    const saved = await downloadAttachment("https://cdn.test/1", dir, "../../escape.txt");

    expect(path.dirname(saved)).toBe(dir);
    expect(saved.endsWith("-escape.txt")).toBe(true);
  });

  it("shortens an over-long name from the front, keeping its extension", async () => {
    const saved = await downloadAttachment("https://cdn.test/1", dir, `${"é".repeat(200)}.png`);

    expect(Buffer.byteLength(path.basename(saved))).toBeLessThanOrEqual(200);
    expect(saved.endsWith("é.png")).toBe(true);
    expect(fs.readFileSync(saved, "utf8")).toBe("contents of https://cdn.test/1");
  });
});
