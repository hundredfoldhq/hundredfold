import fs from "node:fs/promises";
import path from "node:path";
import { watch, type FSWatcher } from "chokidar";
import { nameAliases } from "../shared/codename.js";
import type { HundredfoldConfig } from "../shared/types.js";
import { isAppEnabled } from "./config.js";
import { resolveContainedPath } from "./contain.js";
import { APPS_DIR } from "./paths.js";
import { RESERVED_APP_IDS } from "./reserved.js";

/** An app id names its folder, the `/api/apps/<id>` route and the CLI word. */
export const APP_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,38}$/;

/** Words the CLI reads before an id, so an app of that name could never be reached. The gateway's own codenames are
 *  reserved for the same reason plugin ids reserve them: a caller that trusts a well-known id must not be reachable
 *  by a user-supplied one. */
const RESERVED_IDS = new Set([...RESERVED_APP_IDS, ...nameAliases((n) => n.codename)]);

/** In the order they are tried. */
export const ENTRY_FILES = ["app.tsx", "app.ts", "app.jsx", "app.js"] as const;

/** `disabled` is applied by whoever knows the operator's lists, not by the scan. */
export type AppStatus = "ok" | "error" | "disabled";

/** One folder under `apps/`. A folder that fails still gets a row: an app that vanishes from the list when it breaks is
 *  one nobody can fix. */
export interface DiscoveredApp {
  id: string;
  /** Absolute folder, symlinks resolved. */
  dir: string;
  /** Absolute entry file, or null when the folder has none or it escapes the folder. */
  entry: string | null;
  status: "ok" | "error";
  error?: string;
}

/** A folder that is not an app one can address: no route may name it. */
export function validateAppId(id: string): string | null {
  if (!APP_ID_PATTERN.test(id)) {
    return `id "${id}" must be 2-39 characters of lowercase letters, digits and hyphens, starting with a letter or digit`;
  }
  if (RESERVED_IDS.has(id)) return `id "${id}" is reserved`;
  return null;
}

/** One row of the inventory: a folder's state with the operator's decision applied. A folder that does not load is
 *  `error` whether or not it is enabled, so a broken app can be seen and fixed before anyone turns it on. */
export interface AppInventoryRow {
  id: string;
  status: AppStatus;
  enabled: boolean;
  error?: string;
}

export function inventoryRow(app: DiscoveredApp, config: Pick<HundredfoldConfig, "apps">): AppInventoryRow {
  const enabled = isAppEnabled(app.id, config);
  const status: AppStatus = app.status === "error" ? "error" : enabled ? "ok" : "disabled";
  return { id: app.id, status, enabled, ...(app.error ? { error: app.error } : {}) };
}

async function isDirectory(target: string): Promise<boolean> {
  try {
    return (await fs.stat(target)).isDirectory();
  } catch {
    return false;
  }
}

async function readApp(dir: string): Promise<DiscoveredApp | null> {
  const id = path.basename(dir);
  const broken = (error: string): DiscoveredApp => ({ id, dir, entry: null, status: "error", error });

  const idProblem = validateAppId(id);
  if (idProblem) return broken(idProblem);

  const resolvedDir = await fs.realpath(dir).catch(() => null);
  // Gone between the listing and this read: not installed, not a load error.
  if (!resolvedDir) return null;

  for (const name of ENTRY_FILES) {
    const candidate = path.join(resolvedDir, name);
    try {
      await fs.stat(candidate);
    } catch {
      continue;
    }
    const entry = await resolveContainedPath(resolvedDir, candidate);
    if (!entry) return { ...broken(`${name} resolves outside the app folder`), dir: resolvedDir };
    return { id, dir: resolvedDir, entry, status: "ok" };
  }
  return { ...broken(`no entry file: add ${ENTRY_FILES.join(", ")}`), dir: resolvedDir };
}

async function readInstalledApps(root: string): Promise<DiscoveredApp[]> {
  let entries;
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch (err) {
    // No apps/ folder is zero apps, not an error.
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    throw err;
  }
  const folders = await Promise.all(
    entries.map(async (entry) => {
      // Dot folders are tooling (`.git`, editor state), never apps.
      if (entry.name.startsWith(".")) return null;
      const dir = path.join(root, entry.name);
      return entry.isDirectory() || (entry.isSymbolicLink() && (await isDirectory(dir))) ? dir : null;
    }),
  );
  const apps = await Promise.all(folders.filter((dir): dir is string => dir !== null).map(readApp));
  return apps.filter((app): app is DiscoveredApp => app !== null).sort((a, b) => a.id.localeCompare(b.id));
}

const inFlight = new Map<string, Promise<DiscoveredApp[]>>();
const followUps = new Map<string, Promise<DiscoveredApp[]>>();

/**
 * The whole inventory, read from disk. Concurrent callers share one scan: a rescan landing on top of one still running
 * would report an inventory assembled from two moments.
 */
export function scanApps(root: string = APPS_DIR): Promise<DiscoveredApp[]> {
  const running = inFlight.get(root);
  if (running) return running;
  const scan = readInstalledApps(root).finally(() => inFlight.delete(root));
  inFlight.set(root, scan);
  return scan;
}

/**
 * A scan that reads the disk from now on, for a caller that knows something just changed: a scan already running may
 * have listed the folder before the change. However many callers ask while one runs, they share one follow-up.
 */
export function rescanApps(root: string = APPS_DIR): Promise<DiscoveredApp[]> {
  const running = inFlight.get(root);
  if (!running) return scanApps(root);
  const queued = followUps.get(root);
  if (queued) return queued;
  const next = running.catch(() => []).then(() => {
    followUps.delete(root);
    return scanApps(root);
  });
  followUps.set(root, next);
  return next;
}

/** The one app a request names, or null when nothing is installed under that id. The id is held to the id shape
 *  first, so a request can never name a path that discovery would refuse. */
export async function loadApp(id: string, root: string = APPS_DIR): Promise<DiscoveredApp | null> {
  if (!APP_ID_PATTERN.test(id)) return null;
  return readApp(path.join(root, id));
}

/** Folders an app carries without consisting of: its dependencies and the checkout it came from. Both are large and
 *  change without the app changing. */
const UNWATCHED_DIRS = new Set(["node_modules", ".git"]);

/** Read relative to the apps root, so a home that sits under a path with one of those names is still watched. */
export function isUnwatchedAppPath(root: string, target: string): boolean {
  return path.relative(root, target).split(path.sep).some((segment) => UNWATCHED_DIRS.has(segment));
}

/** The app a changed path belongs to: the first segment under the root. Null for the root itself. */
export function appIdOfPath(root: string, target: string): string | null {
  const first = path.relative(root, target).split(path.sep)[0];
  return first && first !== ".." ? first : null;
}

export interface AppsWatcher {
  close(): Promise<void>;
}

/**
 * Watch `apps/` and report which apps changed, once per quiet period. Any file change in a folder rebuilds that app and
 * no other, which is why the callback takes the ids rather than announcing "something changed".
 */
export async function watchApps(
  onChanged: (ids: string[]) => void,
  options: { root?: string; debounceMs?: number } = {},
): Promise<AppsWatcher> {
  const root = options.root ?? APPS_DIR;
  const debounceMs = options.debounceMs ?? 300;
  // Make the root so a new instance can discover its first app.
  await fs.mkdir(root, { recursive: true });

  const pending = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    timer = null;
    const ids = [...pending];
    pending.clear();
    if (ids.length > 0) onChanged(ids);
  };

  const watcher: FSWatcher = watch(root, {
    ignoreInitial: true,
    ignored: (target) => isUnwatchedAppPath(root, target),
  });
  watcher.on("all", (event, target) => {
    const id = appIdOfPath(root, target);
    // A file directly under the root (a README) is not an app; a folder appearing or going is.
    if (!id || (path.dirname(target) === root && event !== "addDir" && event !== "unlinkDir")) return;
    pending.add(id);
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, debounceMs);
  });
  // Chokidar reports a watch failure (EMFILE, a vanished root) as an event. Left unhandled it is thrown at the process.
  watcher.on("error", () => {});
  await new Promise<void>((resolve) => watcher.once("ready", () => resolve()));

  return {
    async close() {
      // Closing the watcher does not disarm a debounce already counting down.
      if (timer) clearTimeout(timer);
      timer = null;
      pending.clear();
      await watcher.close();
    },
  };
}
