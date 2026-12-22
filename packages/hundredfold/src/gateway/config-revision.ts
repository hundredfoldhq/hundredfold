import crypto from "node:crypto";
import fs from "node:fs";
import { parseConfig } from "../shared/config.js";
import { CONFIG_PATH } from "../shared/paths.js";
import type { HundredfoldConfig } from "../shared/types.js";
import { wireHeader, wireHeaderDisplay, wireHeaderDisplayAliases } from "../shared/wire-names.js";

/**
 * Which config.yaml a page was looking at when it loaded, so a save that would
 * overwrite somebody else's edit can be refused instead of landing.
 *
 * The Settings page PUTs a whole config document it read at load time, and the
 * gateway merges that document over whatever is on disk now. Between those two
 * moments an operator can hand-edit the file, and a key they added is a key the
 * page never had — the merge keeps it, but a key they *changed* loses to the
 * page's stale copy, silently. The revision closes that window: it is taken from
 * the file, not from the in-memory config, because the file is what the merge
 * reads and therefore what a conflict is actually about.
 */
export const CONFIG_REVISION_HEADER = wireHeaderDisplay("config-revision");

/** Both spellings, for a response: a page from either build reads the one it knows. */
export const CONFIG_REVISION_RESPONSE_HEADERS = wireHeaderDisplayAliases("config-revision");

/** The lowercase key Node hands request headers over under. */
const REQUEST_HEADER_KEY = wireHeader("config-revision");

/** Put the revision on a response under every spelling of the header. */
export function setConfigRevisionHeaders(res: { setHeader(name: string, value: string): unknown }, revision: string): void {
  for (const name of CONFIG_REVISION_RESPONSE_HEADERS) res.setHeader(name, revision);
}

/** The revision of one version of config.yaml's text. */
export function configRevisionOf(text: Buffer | string): string {
  return crypto.createHash("sha256").update(text).digest("hex");
}

/** config.yaml's bytes, or undefined when there is no file yet. */
function readConfigBytes(configPath: string): Buffer | undefined {
  try {
    return fs.readFileSync(configPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
}

/**
 * A revision for config.yaml as it is on disk right now. Hashing the bytes rather
 * than reading an mtime keeps it honest across a rename-based atomic write, whose
 * mtime moves for a write that changed nothing.
 *
 * A file that is not there yet has the empty revision, which is a real value and
 * not an error: `hundredfold setup` has not run, and the first PUT is allowed to create
 * the file. It stops being empty the moment the file exists.
 */
export function currentConfigRevision(configPath: string = CONFIG_PATH): string {
  const bytes = readConfigBytes(configPath);
  return bytes ? configRevisionOf(bytes) : "";
}

/** Marks the revision of a file that would not load. It equals no file's revision, so a save carrying it is refused. */
const UNLOADABLE_PREFIX = "unloadable-";

/**
 * A config and its revision, both from ONE read of config.yaml. The in-memory config
 * trails a hand edit until the file watcher reloads it, so pairing it with the file's
 * revision would let a page save the old values over the edit.
 *
 * `lastLoaded` stands in when there is no document to serve: no file yet, or one that
 * does not load. `loads` is false in the second case only, and a writer must not then
 * write over the file.
 */
export function readConfigSnapshot(
  lastLoaded: () => HundredfoldConfig,
  configPath: string = CONFIG_PATH,
): { config: HundredfoldConfig; revision: string; loads: boolean } {
  const bytes = readConfigBytes(configPath);
  if (!bytes) return { config: lastLoaded(), revision: "", loads: true };
  const revision = configRevisionOf(bytes);
  try {
    return { config: parseConfig(bytes.toString("utf-8")), revision, loads: true };
  } catch {
    return { config: lastLoaded(), revision: `${UNLOADABLE_PREFIX}${revision}`, loads: false };
  }
}

/**
 * Whether a save (PUT /api/config or POST /api/onboarding) is writing over a config it has not seen.
 *
 * A request with no header is not stale — it opted out, and that is deliberate:
 * partial saves that touch one key, and the onboarding wizard's, never read the
 * document they are merging into, so there is no revision they could send.
 */
export function isStaleConfigRevision(
  headers: Record<string, string | string[] | undefined>,
  current: string,
): boolean {
  const sent = headers[REQUEST_HEADER_KEY];
  if (typeof sent !== "string" || !sent) return false;
  return sent !== current;
}

/** What the operator is told when config.yaml does not load, so saving would replace whatever it holds. */
export const CONFIG_UNLOADABLE_BODY = {
  error: "config.yaml did not load, so saving now could overwrite what is in the file",
  code: "CONFIG_CONFLICT",
  remedy: "Fix config.yaml if it is still invalid (the gateway log says why), reload the config, then reapply your edit and save again.",
} as const;

/** What the operator is told when their save would have overwritten a hand edit. */
export const CONFIG_CONFLICT_BODY = {
  error: "config.yaml changed on disk after this page loaded it — saving now would overwrite that change",
  code: "CONFIG_CONFLICT",
  remedy: "Reload the config to pick up the change on disk, then reapply your edit and save again.",
} as const;

/** The body of a refused save, going by the revision it sent. */
export function configConflictBody(headers: Record<string, string | string[] | undefined>) {
  return String(headers[REQUEST_HEADER_KEY]).startsWith(UNLOADABLE_PREFIX) ? CONFIG_UNLOADABLE_BODY : CONFIG_CONFLICT_BODY;
}
