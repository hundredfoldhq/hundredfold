import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import type { ServerResponse } from "node:http";
import Database from "better-sqlite3";
import { WORK_ITEMS_BACKUP_SUFFIX } from "../../work-items/migrate.js";

/**
 * GET /api/knowledge/read never serves a credential file: it holds to the same
 * standing file-read policy as the managed file reads, at any offset and by any
 * name that reaches the file. Ordinary instance files still read.
 */

// Isolated home BEFORE the api import (registry reads HUNDREDFOLD_HOME at load).
process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-knowledge-creds-home-"));

type Api = typeof import("../api.js");
let api: Api;

const home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-knowledge-creds-data-"));
const MARKER = "DUMMY-CREDENTIAL-zq9";
let database: Database.Database;

const CREDENTIAL_FILES = [
  "secrets/api-keys.json",
  "secrets/mcp-session-capability.key",
  "gateway.json",
  "gateway.json.tmp-123",
  "auth-devices.json",
  "auth-devices.json.tmp-123",
  "pairing-codes.json",
  "pairing-codes.json.tmp-123",
  "pair-challenge-abcdefghijklmnop",
  "config.yaml",
  "config.yaml.pre-board-walk-2026",
  ".env",
  ".migration-backups/rename-1/config.yaml",
  ".whatsapp-auth/creds.json",
  ".whatsapp-auth/second/pre-key-1.json",
  ...["config.yaml", "gateway.json", "auth-devices.json", "pairing-codes.json"].flatMap((name) => [
    `${name}~`, `${name}-old`, `${name}_bak`, `#${name}#`, `.${name}.swp`,
  ]),
  ".migration-backups/rename-1/gateway.json~",
  ".migration-backups/rename-1/profiles/_home_someone_settings.json",
  "tmp/session-env.sh",
  "tmp/session-env.sh.tmp",
  "tmp/account-keys.sh",
  "tmp/account-keys.sh.tmp",
  "tmp/mcp/sess/config.json",
  "tmp/codex-homes/sess/config.toml",
  "knowledge/credentials.json",
];

/** Copies of a live database and its journals, whatever they are called. */
const DATABASE_COPIES = [
  `sessions/registry.db${WORK_ITEMS_BACKUP_SUFFIX}`,
  "sessions/backups/registry.db.pre-0.35.0-from-0.34.2-2026-01-02T03-04-05-678Z",
  "sessions/registry.db.old",
  "sessions/registry.db2",
  "docs/registry.db.txt",
  "knowledge/plain-name.md",
];

const ORDINARY_FILES = [
  "knowledge/pricing.md",
  "knowledge/config.yaml",
  "knowledge/registry.db.md",
  "knowledge/users.db.backup-plan.md",
  "docs/sqlite.db-migrations.md",
  "docs/app.sqlite-notes.md",
  "docs/app.db.schema.sql",
  "knowledge/users.db.csv",
  "skills/notes/scripts/store.db.py",
  ".migration-backups/0.34.2-x/skills/notes/SKILL.md",
  "docs/architecture.md",
  "skills/notes/SKILL.md",
  "org/ops/writer.yaml",
  "tmp/evidence.log",
];

function seed(rel: string, content: string): void {
  const abs = path.join(home, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
}

/** A real write-ahead database with its -wal and -shm, a rollback journal, and copies of each kind. */
function seedDatabases(): void {
  const live = path.join(home, "sessions", "registry.db");
  fs.mkdirSync(path.join(home, "sessions", "backups"), { recursive: true });
  database = new Database(live);
  database.pragma("journal_mode = WAL");
  database.exec(`CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('${MARKER}')`);
  for (const sidecar of ["-wal", "-shm"]) fs.copyFileSync(live + sidecar, `${live}${WORK_ITEMS_BACKUP_SUFFIX}${sidecar}`);
  for (const rel of DATABASE_COPIES) fs.copyFileSync(live, path.join(home, rel));

  const other = path.join(home, "sessions", "other.db");
  const rollback = new Database(other);
  rollback.pragma("journal_mode = PERSIST");
  rollback.exec(`CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('${MARKER}')`);
  rollback.close();
  fs.symlinkSync(live, path.join(home, "docs", "database.md"));
}

const apiCtx = {
  getConfig: () => ({ gateway: {}, engines: { default: "codex" }, sessions: {} }),
  connectors: new Map(),
  startTime: Date.now(),
  emit: () => {},
  hundredfoldHome: home,
  sessionManager: {
    getEngines: () => new Map(),
    getEngine: () => undefined,
    getQueue: () => ({ getPendingCount: () => 0, getTransportState: (_k: string, s: string) => s }),
  },
} as unknown as import("../api.js").ApiContext;

/** `query` is sent exactly as written, so a case can carry its own percent-encoding. */
async function read(query: string): Promise<{ status: number; text: string }> {
  const req = Object.assign(Readable.from([]), {
    method: "GET",
    url: `/api/knowledge/read?${query}`,
    headers: { host: "gateway.test" },
  });
  let status = 200;
  const chunks: Buffer[] = [];
  const res = {
    writeHead(s: number) { status = s; return this; },
    setHeader() { return this; },
    end(buf?: Buffer | string) { if (buf) chunks.push(Buffer.from(buf)); },
  } as unknown as ServerResponse;
  await api.handleApiRequest(req as unknown as Parameters<Api["handleApiRequest"]>[0], res, apiCtx);
  return { status, text: Buffer.concat(chunks).toString("utf-8") };
}

const at = (rel: string) => `path=${encodeURIComponent(rel)}`;

async function expectRefused(query: string): Promise<void> {
  const { status, text } = await read(query);
  expect(status, query).toBe(403);
  expect(text, query).not.toContain(MARKER.slice(3));
}

beforeAll(async () => {
  for (const rel of CREDENTIAL_FILES) seed(rel, MARKER);
  for (const rel of ORDINARY_FILES) seed(rel, `ordinary ${rel}`);
  fs.symlinkSync(path.join(home, "secrets", "api-keys.json"), path.join(home, "knowledge", "linked.md"));
  fs.symlinkSync(path.join(home, "secrets"), path.join(home, "docs", "vault"));
  fs.symlinkSync(path.join(home, "gateway.json"), path.join(home, "skills", "linked.md"));
  seedDatabases();
  api = await import("../api.js");
}, 60_000);

afterAll(() => database?.close());

describe("GET /api/knowledge/read refuses credential files", () => {
  it.each(CREDENTIAL_FILES)("%s", async (rel) => {
    await expectRefused(at(rel));
  });

  it("at a non-zero or malformed offset", async () => {
    for (const offset of ["3", "19", "100000", "-1", "abc"]) {
      await expectRefused(`${at("secrets/api-keys.json")}&offset=${offset}`);
    }
  });

  it("through a symlink inside the home, to a file or to a folder", async () => {
    await expectRefused(at("knowledge/linked.md"));
    await expectRefused(at("docs/vault/api-keys.json"));
    await expectRefused(at("skills/linked.md"));
    await expectRefused(at("docs/database.md"));
  });

  it("by a percent-encoded path", async () => {
    await expectRefused("path=secrets%2Fapi-keys.json");
    await expectRefused("path=%73ecrets/%61pi-keys.json");
    await expectRefused("path=gateway%2Ejson");
    const twice = await read("path=secrets%252Fapi-keys.json");
    expect(twice.status).toBe(404);
  });

  it("by a case variant", async () => {
    // Where names are case-sensitive the variant names no file.
    for (const rel of ["SECRETS/api-keys.json", "Gateway.JSON"]) {
      const { status, text } = await read(at(rel));
      expect([403, 404], rel).toContain(status);
      expect(text).not.toContain(MARKER);
    }
  });

  it("by a case variant where the filesystem folds case", async () => {
    // Stands in for the on-disk spelling a case-insensitive filesystem would resolve.
    seed("Secrets/api-keys.json", MARKER);
    const platform = vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    try {
      await expectRefused(at("Secrets/api-keys.json"));
    } finally {
      platform.mockRestore();
    }
  });
});

describe("GET /api/knowledge/read refuses binary files, judged by content", () => {
  it.each([
    "sessions/registry.db",
    "sessions/registry.db-wal",
    "sessions/registry.db-shm",
    "sessions/other.db-journal",
    `sessions/registry.db${WORK_ITEMS_BACKUP_SUFFIX}-wal`,
    `sessions/registry.db${WORK_ITEMS_BACKUP_SUFFIX}-shm`,
    ...DATABASE_COPIES,
  ])("%s", async (rel) => {
    await expectRefused(at(rel));
    await expectRefused(`${at(rel)}&offset=9000`);
  });
});

describe("GET /api/knowledge/read still serves ordinary files", () => {
  it.each(ORDINARY_FILES)("%s", async (rel) => {
    const { status, text } = await read(at(rel));
    expect(status).toBe(200);
    expect(JSON.parse(text).content).toBe(`ordinary ${rel}`);
  });
});
