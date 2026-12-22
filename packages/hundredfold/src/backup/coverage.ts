import fs from "node:fs";
import path from "node:path";
import { LEGACY_CODENAME, NAMES } from "../shared/codename.js";
import { MOUNT_SENTINEL } from "../shared/remote-target.js";

/**
 * What a snapshot does with each thing in an instance home. A name in neither table is one no rule
 * covers: the run reports it, so a new directory is never left out quietly.
 */

export interface SavedEntry {
  /** A restore removes the whole entry before unpacking. The others are written over, so what the target alone holds stays. */
  replacedOnRestore?: boolean;
  /** Dependency trees, checkouts, virtualenvs and temp folders inside it are left out. */
  skipsBulk?: boolean;
  /** It can hold databases in use, which are copied through SQLite rather than by tar. */
  liveDatabases?: boolean;
  /** Paths below it that are left out. */
  without?: readonly string[];
}

const AUTHORED = { skipsBulk: true, liveDatabases: true } as const;
const REPLACED = { ...AUTHORED, replacedOnRestore: true } as const;

export const SAVED: Readonly<Record<string, SavedEntry>> = {
  "config.yaml": { replacedOnRestore: true },
  cron: REPLACED,
  docs: REPLACED,
  knowledge: REPLACED,
  org: REPLACED,
  secrets: REPLACED,
  skills: REPLACED,
  "CLAUDE.md": {},
  "AGENTS.md": {},
  "board-walk.md": {},
  "skills.json": {},
  [`.${NAMES.codename}-template-skills.json`]: {},
  [`.${LEGACY_CODENAME}-template-skills.json`]: {},
  calendar: AUTHORED,
  scripts: AUTHORED,
  connectors: AUTHORED,
  plugins: AUTHORED,
  apps: AUTHORED,
  // An app's own files: nothing inside is assumed to be reproducible.
  "app-data": { liveDatabases: true },
  // What people attached is kept whole, whatever it is called.
  files: {},
  uploads: {},
  attachments: { without: ["tmp"] },
  ".claude": { ...AUTHORED, without: ["skills"] },
  ".migration-backups": {},
  state: { liveDatabases: true, without: ["pty-snapshots", "home-move-pending.json"] },
};

/** Left out on purpose, and why. */
export const SKIPPED: Readonly<Record<string, string>> = {
  logs: "logs",
  tmp: "temporary files and per-session engine settings",
  cache: "caches",
  models: "downloaded speech models",
  ".agents": "skill links, rebuilt at start",
  "gateway.json": "the running gateway's port and token, written at start",
  "gateway.pid": "the running gateway's process id",
  "hook-relay.mjs": "rewritten at start",
  "pairing-codes.json": "short-lived pairing codes",
  "auth-devices.json": "paired devices: restoring it would let a revoked device back in",
  ".whatsapp-auth": "WhatsApp link keys, which stop working once older than the link: link again",
  ".owner-only-healed": "a one-time permission repair marker",
  [MOUNT_SENTINEL]: "written when a remote mount needs it",
  workflows: "a removed feature that nothing reads",
  "instances.json": "the old instance list, now kept outside the home",
  ".git": "a checkout",
  node_modules: "installed dependencies",
  ".DS_Store": "desktop metadata",
};

const PAIRING_CHALLENGE_PREFIX = "pair-challenge-";

export const BULK_NAMES: readonly string[] = ["node_modules", "tmp", ".git", ".venv", "__pycache__"];

/** `sessions/` holds the registry, copied on its own, and one folder per session that has engine files. */
const SESSION_FILES = /^(registry\.db(-wal|-shm|-journal|\.version)?|restart-interrupted\.jsonl|backups)$/;
/** The only engine conversation kept inside the home. */
const SESSION_SAVED = "pi-session";

export interface HomeContent {
  /** Home-relative paths to archive. */
  paths: string[];
  /** Names no rule covers, so they are not in the snapshot. */
  unlisted: string[];
  /** Saved entries that are links out of the home: only the link is in the snapshot. */
  linkedOnly: string[];
}

function isLinkOutOfHome(home: string, target: string): boolean {
  try {
    if (!fs.lstatSync(target).isSymbolicLink()) return false;
    return !fs.realpathSync(target).startsWith(`${fs.realpathSync(home)}${path.sep}`);
  } catch {
    return false;
  }
}

function addSessions(home: string, content: HomeContent): void {
  const root = path.join(home, "sessions");
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (SESSION_FILES.test(entry.name)) continue;
    if (!entry.isDirectory()) {
      content.unlisted.push(`sessions/${entry.name}`);
      continue;
    }
    for (const name of fs.readdirSync(path.join(root, entry.name))) {
      const relative = `sessions/${entry.name}/${name}`;
      (name === SESSION_SAVED ? content.paths : content.unlisted).push(relative);
    }
  }
}

export function homeContent(home: string): HomeContent {
  const content: HomeContent = { paths: [], unlisted: [], linkedOnly: [] };
  for (const name of fs.readdirSync(home).sort()) {
    if (name === "sessions") addSessions(home, content);
    else if (Object.hasOwn(SAVED, name)) {
      content.paths.push(name);
      if (isLinkOutOfHome(home, path.join(home, name))) content.linkedOnly.push(name);
    } else if (!Object.hasOwn(SKIPPED, name) && !name.startsWith(PAIRING_CHALLENGE_PREFIX)) content.unlisted.push(name);
  }
  return content;
}
