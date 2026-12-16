import { afterAll, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assessFileRead } from "../../../shared/file-read-policy.js";
import { readTokens, tokenFilePath, writeTokens } from "../token-files.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-google-tokens-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const TOKENS = { accessToken: "SECRET-access", refreshToken: "SECRET-refresh", expiresAt: "2026-03-02T10:00:00.000Z" };
let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(tmp, "home-"));
  fs.writeFileSync(path.join(home, "config.yaml"), "");
});

const mode = (file: string) => fs.statSync(file).mode & 0o777;

describe("token files", () => {
  it("are one per owner under secrets/calendar, named without the owner's id", () => {
    const file = tokenFilePath(home, "user:someone");
    expect(path.dirname(file)).toBe(path.join(home, "secrets", "calendar"));
    expect(path.basename(file)).toMatch(/^[0-9a-f]{32}\.json$/);
    expect(file).not.toBe(tokenFilePath(home, "@operator"));
  });

  it("round-trip, leaving no temporary file", () => {
    writeTokens(home, "@operator", TOKENS);
    writeTokens(home, "@operator", { ...TOKENS, accessToken: "next" });
    expect(readTokens(home, "@operator")).toEqual({ ...TOKENS, accessToken: "next" });
    expect(fs.readdirSync(path.join(home, "secrets", "calendar"))).toHaveLength(1);
    expect(readTokens(home, "user:nobody")).toBeUndefined();
  });

  it.skipIf(process.platform === "win32")("are readable by the gateway's user alone, even where looser ones were", () => {
    const file = tokenFilePath(home, "@operator");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.chmodSync(path.dirname(file), 0o755);
    fs.writeFileSync(file, "{}", { mode: 0o644 });
    writeTokens(home, "@operator", TOKENS);
    expect(mode(file)).toBe(0o600);
    expect(mode(path.dirname(file))).toBe(0o700);
  });

  it("read as absent when damaged, without quoting what is in them", () => {
    const file = tokenFilePath(home, "@operator");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    for (const contents of ['SECRET-not-json', '{"refreshToken":1}', "null"]) {
      fs.writeFileSync(file, contents);
      expect(readTokens(home, "@operator")).toBeUndefined();
    }
  });

  it("are refused to a session's file reads, by their own name or through a link", () => {
    writeTokens(home, "@operator", TOKENS);
    const file = tokenFilePath(home, "@operator");
    const refused = { allowed: false, reason: "Refusing to read Hundredfold secrets" };
    expect(assessFileRead(file, { hundredfoldHome: home })).toEqual(refused);
    const link = path.join(home, "notes.txt");
    fs.symlinkSync(file, link);
    expect(assessFileRead(link, { hundredfoldHome: home })).toEqual(refused);
  });
});
