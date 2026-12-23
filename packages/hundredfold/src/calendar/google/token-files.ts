import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * A calendar owner's Google credentials, one file each under `secrets/calendar/` (FR-067). `secrets/` is
 * refused to every file read a session can make (shared/protected-home-entries.ts). Nothing here logs or
 * throws with a file's contents.
 */

export interface GoogleTokens {
  refreshToken: string;
  accessToken: string;
  /** When the access token stops working. */
  expiresAt: string;
}

export function tokenFilePath(home: string, owner: string): string {
  const name = createHash("sha256").update(owner).digest("hex").slice(0, 32);
  return path.join(home, "secrets", "calendar", `${name}.json`);
}

const isTokens = (value: unknown): value is GoogleTokens => {
  const tokens = value as Partial<GoogleTokens> | null;
  return typeof tokens?.refreshToken === "string" && typeof tokens.accessToken === "string"
    && typeof tokens.expiresAt === "string";
};

/** Undefined when there is no file, or it does not hold tokens: either way the owner has to connect again. */
export function readTokens(home: string, owner: string): GoogleTokens | undefined {
  let raw: string;
  try {
    raw = fs.readFileSync(tokenFilePath(home, owner), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return isTokens(parsed) ? parsed : undefined;
  } catch {
    // A parse error quotes the text it choked on, so it goes nowhere.
    return undefined;
  }
}

/** Write atomically, readable by the gateway's user alone. */
export function writeTokens(home: string, owner: string, tokens: GoogleTokens): void {
  const file = tokenFilePath(home, owner);
  const directory = path.dirname(file);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  fs.chmodSync(directory, 0o700);
  const temporary = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    const handle = fs.openSync(temporary, "wx", 0o600);
    try {
      fs.writeFileSync(handle, JSON.stringify(tokens));
      fs.fsyncSync(handle);
    } finally {
      fs.closeSync(handle);
    }
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

export function removeTokens(home: string, owner: string): void {
  fs.rmSync(tokenFilePath(home, owner), { force: true });
}

/**
 * Copy one owner's token file to another's as it is, bytes and all, so that a file this does not understand is not lost
 * by the move of a connection (Bring over, call C80). The copy is written whole and then put in place, readable by the
 * gateway's user alone. False when there is no file to copy. The original is left: its owner removes it once the rows
 * have followed.
 */
export function copyTokens(home: string, from: string, to: string): boolean {
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(tokenFilePath(home, from));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
  const file = tokenFilePath(home, to);
  const directory = path.dirname(file);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  fs.chmodSync(directory, 0o700);
  const temporary = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    const handle = fs.openSync(temporary, "wx", 0o600);
    try {
      fs.writeFileSync(handle, bytes);
      fs.fsyncSync(handle);
    } finally {
      fs.closeSync(handle);
    }
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  return true;
}
