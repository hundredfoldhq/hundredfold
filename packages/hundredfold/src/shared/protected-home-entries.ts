import fs from "node:fs";
import path from "node:path";
import { MOUNT_SENTINEL } from "./remote-target.js";

/**
 * The Hundredfold instance-home half of the file-read policy: which files
 * inside ANY Hundredfold home a host can reach are never readable for ingestion, and
 * how a directory is recognized as such a home. Split from
 * shared/file-read-policy.ts, which composes it with the name- and
 * location-based refusals.
 */

export function realpathOrResolved(absPath: string): string {
  const resolved = path.resolve(absPath);
  try {
    return fs.realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

export function isInsidePath(child: string, parent: string): boolean {
  const c = path.resolve(child);
  const p = path.resolve(parent);
  return c === p || c.startsWith(p + path.sep);
}

/** A credential file under its own name or as a copy beside it: any suffix (`.tmp-1`, `~`, `-old`)
 *  and an editor's leading `.` or `#`. */
function fileAndCopies(name: string): RegExp {
  return new RegExp(`^[.#]?${name.replaceAll(".", "\\.")}(?![a-z0-9])`);
}

const CONFIG_YAML = fileAndCopies("config.yaml");

/** The home's own credential files: `gateway.json` carries the gateway token, the device and
 *  pairing files are auth state, and `config.yaml` can carry literal connector and MCP keys. */
const CREDENTIAL_FILES: readonly RegExp[] = [
  fileAndCopies("gateway.json"),
  fileAndCopies("auth-devices.json"),
  fileAndCopies("pairing-codes.json"),
  CONFIG_YAML,
];

/**
 * Instance-home entries that hold credentials or a session's engine config —
 * never attachable. `secrets/` is the store itself; a pairing challenge is the
 * proof that mints a pairing code; `.whatsapp-auth/` holds a linked account's
 * keys, and `human-notes/` the pictures and files of people's notes, which only their readers are given. The session database holds every transcript and webhook secret, and
 * `sessions/backups/` holds snapshots of it. Each folder under `.migration-backups/` mirrors the home, so the same
 * credential files are refused there, and `profiles`, which holds settings from
 * outside it; the skills kept beside them are the user's to read. The
 * `tmp/` entries are what the gateway and the remote stage write per session
 * (MCP configs carrying the session capability, `session-env.sh` exporting the
 * gateway token, `account-keys.sh` exporting account keys, engine settings,
 * codex homes with their auth). The rest of
 * `tmp/` stays readable: it is also where agents park ordinary scratch output.
 * Each entry is its path segments below a home; a RegExp segment is a pattern.
 */
const PROTECTED_HOME_ENTRIES: ReadonlyArray<ReadonlyArray<string | RegExp>> = [
  ["secrets"],
  ...CREDENTIAL_FILES.map((file) => [file]),
  [/^pair-challenge-/],
  [".whatsapp-auth"],
  ["human-notes"],
  ["sessions", fileAndCopies("registry.db")],
  ["sessions", "backups"],
  ...[...CREDENTIAL_FILES, "profiles"].map((entry) => [".migration-backups", /./, entry]),
  ["tmp", "mcp"],
  ["tmp", fileAndCopies("mcp.json")],
  ["tmp", fileAndCopies("session-env.sh")],
  ["tmp", fileAndCopies("account-keys.sh")],
  ["tmp", "settings"],
  ["tmp", fileAndCopies("settings.json")],
  ["tmp", "codex-homes"],
  ["tmp", "opencode"],
  ["tmp", fileAndCopies("opencode.json")],
  ["tmp", "pi-mcp"],
  ["tmp", fileAndCopies("musecode-usage.json")],
  ["tmp", CONFIG_YAML],
];

/** Windows and macOS filesystems are case-insensitive by default, and realpath
 *  returns the on-disk case: `Secrets` there is `secrets`. */
function foldsCase(p: path.PlatformPath): boolean {
  return p.sep === "\\" || process.platform === "darwin";
}

function segmentMatches(actual: string, wanted: string | RegExp, fold: boolean): boolean {
  const name = fold ? actual.toLowerCase() : actual;
  return typeof wanted === "string" ? name === wanted : wanted.test(name);
}

function listDirOnce(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

/** Every path the protected entries name under `home` that exists: string
 *  segments joined, pattern segments matched against the directory listing. */
function concreteEntries(home: string): string[] {
  const fold = foldsCase(path);
  const listings = new Map<string, string[]>();
  const listDir = (dir: string): string[] => {
    let names = listings.get(dir);
    if (!names) listings.set(dir, (names = listDirOnce(dir)));
    return names;
  };
  return PROTECTED_HOME_ENTRIES.flatMap((entry) =>
    entry.reduce<string[]>(
      (bases, wanted) =>
        bases.flatMap((base) =>
          typeof wanted === "string" && !fold
            ? [path.join(base, wanted)]
            : listDir(base).filter((name) => segmentMatches(name, wanted, fold)).map((name) => path.join(base, name)),
        ),
      [home],
    ),
  );
}

function exists(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

/** The protected entries of `home` that are links themselves, whether or not what they point at is there. */
export function linkedHomeEntries(home: string): string[] {
  return concreteEntries(path.resolve(home)).filter((entry) => {
    try {
      return fs.lstatSync(entry).isSymbolicLink();
    } catch {
      return false;
    }
  });
}

/**
 * Whether `dir` is a Hundredfold instance home. A host can reach several besides the
 * session's own: on a remote build host, the gateway's home through the mount,
 * and every sibling session stage under the stage root (whose `gateway.json` and
 * `tmp/` are real files, not links into the mount). The mount and every stage —
 * including partial ones such as smoke-test stages that link nothing else —
 * carry the mount sentinel; any instance home carries `secrets` plus
 * `config.yaml` or `gateway.json`; the session's own home counts by name.
 * Presence is `lstat`, deliberately: a stage whose sentinel or `secrets` link
 * dangles (its old mount is gone) is still a stage, and its real `gateway.json`
 * and `tmp/` still hold a token.
 */
function isHundredfoldHome(dir: string, knownHomes: ReadonlySet<string>): boolean {
  if (knownHomes.has(dir) || exists(path.join(dir, MOUNT_SENTINEL))) return true;
  return exists(path.join(dir, "secrets")) && (exists(path.join(dir, "config.yaml")) || exists(path.join(dir, "gateway.json")));
}

/** What one policy call knows about the session's own home — computed once. */
export interface HomeGuard {
  knownHomes: ReadonlySet<string>;
  /** Protected entries of the home that are themselves links elsewhere (a
   *  `secrets` link into a differently named vault, `tmp/mcp` moved off the
   *  disk): a path inside `real` is judged as if it sat at `named`. A link
   *  BELOW an entry is caught instead by judging the requested path as named. */
  aliases: ReadonlyArray<{ real: string; named: string }>;
}

export function homeGuard(hundredfoldHomeRaw: string): HomeGuard {
  const home = path.resolve(hundredfoldHomeRaw);
  const aliases: Array<{ real: string; named: string }> = [];
  for (const named of concreteEntries(home)) {
    const real = realpathOrResolved(named);
    if (real !== named) aliases.push({ real, named });
  }
  // The home by name and by realpath, and the home its `secrets` link resolves
  // into — on a remote stage, the gateway mount.
  const knownHomes = new Set([home, realpathOrResolved(home), path.dirname(realpathOrResolved(path.join(home, "secrets")))]);
  return { knownHomes, aliases };
}

/**
 * Every (home, entry) split of `resolved` whose tail names a protected entry —
 * pure path arithmetic, no filesystem. Built from the path's own root so a
 * drive-letter or UNC path splits correctly (`path` is injectable to test the
 * win32 form on any host).
 */
export function protectedEntryCandidates(resolved: string, p: path.PlatformPath = path): Array<{ home: string; entry: string }> {
  const root = p.parse(resolved).root;
  const fold = foldsCase(p);
  const segments = p.relative(root, resolved).split(p.sep).filter(Boolean);
  const out: Array<{ home: string; entry: string }> = [];
  for (const entry of PROTECTED_HOME_ENTRIES) {
    for (let i = 0; i + entry.length <= segments.length; i++) {
      if (!entry.every((wanted, k) => segmentMatches(segments[i + k], wanted, fold))) continue;
      out.push({ home: p.join(root, ...segments.slice(0, i)), entry: segments.slice(i, i + entry.length).join("/") });
    }
  }
  return out;
}

/**
 * The protected entry `resolved` falls inside, under ANY Hundredfold home it sits in —
 * judged at its own path and, when it lies inside a symlinked protected entry of
 * the session's home, at the name it has there. Name matching runs first, so
 * the filesystem is only consulted to confirm a candidate home.
 */
export function protectedHomeEntry(resolved: string, guard: HomeGuard): string | null {
  const views = [resolved];
  for (const { real, named } of guard.aliases) {
    if (isInsidePath(resolved, real)) views.push(path.join(named, path.relative(real, resolved)));
  }
  for (const view of views) {
    for (const { home, entry } of protectedEntryCandidates(view)) {
      if (isHundredfoldHome(home, guard.knownHomes)) return entry;
    }
  }
  return null;
}
