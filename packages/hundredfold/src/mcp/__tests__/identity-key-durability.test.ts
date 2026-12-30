import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectPosixMode } from "../../shared/test-support/posix-mode.js";

const STORED_KEY = /^[A-Za-z0-9_-]{43}\n$/;

describe("the MCP session capability key across a power cut", () => {
  let home: string;
  let secrets: string;
  let keyFile: string;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-mcp-durable-"));
    secrets = path.join(home, "secrets");
    keyFile = path.join(secrets, "mcp-session-capability.key");
    vi.resetModules();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(home, { recursive: true, force: true });
  });

  async function load() {
    const identity = await import("../identity.js");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    return { identity, warn };
  }

  const startLog = () => ({ warn: vi.fn<(message: string) => void>(), error: vi.fn<(message: string) => void>() });

  function leave(content: string): void {
    fs.mkdirSync(secrets, { recursive: true });
    fs.writeFileSync(keyFile, content);
  }

  it.each([
    ["empty", ""],
    ["all zero bytes", "\0".repeat(44)],
  ])("replaces a key file that is %s, and says so", async (_name, content) => {
    leave(content);
    const { identity, warn } = await load();

    const capability = identity.ensureSessionCapability("session-a", keyFile);

    expect(fs.readFileSync(keyFile, "utf-8")).toMatch(STORED_KEY);
    expectPosixMode(keyFile, 0o600);
    expect(identity.verifySessionCapability("session-a", capability, keyFile)).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toContain("was empty");
    expect(fs.readdirSync(secrets)).toEqual([path.basename(keyFile)]);
  });

  it("replaces an empty key at start, before any session asks", async () => {
    leave("");
    const { identity } = await load();
    const log = startLog();

    identity.prepareSessionCapabilityKey(log, keyFile);

    expect(fs.readFileSync(keyFile, "utf-8")).toMatch(STORED_KEY);
    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["cut short", "abc123"],
    ["not a key", "not a key at all\n"],
    ["blank but written", "\n"],
  ])("leaves a key that is %s in place and fails with a clear error", async (_name, content) => {
    leave(content);
    const { identity } = await load();
    const log = startLog();

    expect(() => identity.ensureSessionCapability("session-a", keyFile))
      .toThrow(`Invalid MCP session capability key at ${keyFile} (delete the file`);
    expect(() => identity.prepareSessionCapabilityKey(log, keyFile)).not.toThrow();
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining(keyFile));
    expect(fs.readFileSync(keyFile, "utf-8")).toBe(content);
  });

  it("flushes the bytes before the key has its name, and the directory after", async () => {
    const { identity } = await load();
    const steps: string[] = [];
    const sync = fs.fsyncSync;
    const link = fs.linkSync;
    vi.spyOn(fs, "fsyncSync").mockImplementation((fd) => {
      const step = fs.fstatSync(fd).isDirectory() ? "sync directory" : "sync file";
      // Recorded once it has happened: a refused sync is not a step.
      sync(fd);
      steps.push(step);
    });
    vi.spyOn(fs, "linkSync").mockImplementation((from, to) => {
      steps.push("name");
      link(from, to);
    });

    identity.ensureSessionCapability("session-a", keyFile);

    // Windows cannot sync a directory.
    expect(steps).toEqual(process.platform === "win32" ? ["sync file", "name"] : ["sync file", "name", "sync directory"]);
  });

  it("leaves no key and no temporary file when the flush fails", async () => {
    const { identity } = await load();
    vi.spyOn(fs, "fsyncSync").mockImplementation(() => {
      throw new Error("disk gone");
    });

    expect(() => identity.ensureSessionCapability("session-a", keyFile)).toThrow("disk gone");
    expect(fs.readdirSync(secrets)).toEqual([]);
  });

  it("still writes a whole key on a filesystem without hard links", async () => {
    const { identity } = await load();
    vi.spyOn(fs, "linkSync").mockImplementation(() => {
      throw Object.assign(new Error("not supported"), { code: "EPERM" });
    });

    identity.ensureSessionCapability("session-a", keyFile);

    expect(fs.readFileSync(keyFile, "utf-8")).toMatch(STORED_KEY);
    expect(fs.readdirSync(secrets)).toEqual([path.basename(keyFile)]);
  });

  it("takes the key another process wrote first", async () => {
    const { identity, warn } = await load();
    const theirs = `${Buffer.alloc(32, 7).toString("base64url")}\n`;
    const link = fs.linkSync;
    vi.spyOn(fs, "linkSync").mockImplementation((from, to) => {
      fs.writeFileSync(to, theirs);
      link(from, to);
    });

    const capability = identity.ensureSessionCapability("session-a", keyFile);

    expect(fs.readFileSync(keyFile, "utf-8")).toBe(theirs);
    expect(identity.verifySessionCapability("session-a", capability, keyFile)).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });
});
