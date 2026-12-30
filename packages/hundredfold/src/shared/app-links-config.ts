import { logger } from "./logger.js";

/**
 * `gateway.appLinks`: the apps a phone may hand this gateway's `https` links to (specs/023-app-links/design.md).
 * The gateway serves them at the two `/.well-known` association files. The type, the parsing and the validation
 * live together. A malformed entry is reported and left out; it never stops the gateway from starting.
 */
export interface AppLinksConfig {
  /** `<team id>.<bundle id>` of each iPhone or iPad app. */
  ios?: string[];
  android?: Array<{
    package: string;
    /** SHA-256 fingerprints of the signing certificate, colon-separated, as `keytool` prints them. */
    sha256: string[];
  }>;
}

export interface AndroidAppLink { package: string; sha256: string[] }

const IOS_APP_ID = /^[A-Z0-9]{10}\.[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
const ANDROID_PACKAGE = /^[A-Za-z]\w*(\.[A-Za-z]\w*)+$/;
const FINGERPRINT = /^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/;

interface Parsed { ios: string[]; android: AndroidAppLink[]; problems: string[] }

const isMapping = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A list under `key`; anything else but nothing is a problem. */
function listOf(value: unknown, key: string, problems: string[]): unknown[] {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) return value;
  problems.push(`${key} must be a list`);
  return [];
}

function readAndroid(entry: unknown, key: string, problems: string[]): AndroidAppLink | undefined {
  if (!isMapping(entry)) {
    problems.push(`${key} must be a mapping with package and sha256`);
    return undefined;
  }
  const name = entry.package;
  const packageOk = typeof name === "string" && ANDROID_PACKAGE.test(name);
  if (!packageOk) problems.push(`${key}.package must be an Android package name (got ${JSON.stringify(name)})`);
  if (!Array.isArray(entry.sha256) || entry.sha256.length === 0) {
    problems.push(`${key}.sha256 must be a list of certificate fingerprints`);
    return undefined;
  }
  const sha256: string[] = [];
  entry.sha256.forEach((raw: unknown, index) => {
    const fingerprint = typeof raw === "string" ? raw.trim().toUpperCase() : "";
    if (FINGERPRINT.test(fingerprint)) sha256.push(fingerprint);
    else problems.push(`${key}.sha256[${index}] must be 32 colon-separated hex bytes (got ${JSON.stringify(raw)})`);
  });
  return packageOk && sha256.length > 0 ? { package: name, sha256 } : undefined;
}

/** The entries that can be served, one per app, and what is wrong with the rest. */
export function parseAppLinks(value: unknown): Parsed {
  const problems: string[] = [];
  if (value === undefined || value === null) return { ios: [], android: [], problems };
  if (!isMapping(value)) return { ios: [], android: [], problems: ["gateway.appLinks must be a mapping"] };

  const ios = new Set<string>();
  listOf(value.ios, "gateway.appLinks.ios", problems).forEach((raw, index) => {
    if (typeof raw === "string" && IOS_APP_ID.test(raw.trim())) ios.add(raw.trim());
    else problems.push(`gateway.appLinks.ios[${index}] must be <team id>.<bundle id> (got ${JSON.stringify(raw)})`);
  });

  const android = new Map<string, Set<string>>();
  listOf(value.android, "gateway.appLinks.android", problems).forEach((raw, index) => {
    const app = readAndroid(raw, `gateway.appLinks.android[${index}]`, problems);
    if (!app) return;
    const known = android.get(app.package) ?? new Set<string>();
    for (const fingerprint of app.sha256) known.add(fingerprint);
    android.set(app.package, known);
  });

  return { ios: [...ios], android: [...android].map(([name, known]) => ({ package: name, sha256: [...known] })), problems };
}

let lastWarned = "";

/** Log the block's problems when they change: loadConfig is polled, and one typo must not flood the log. */
export function warnAboutAppLinksProblems(value: unknown): void {
  const { problems } = parseAppLinks(value);
  const key = problems.join("\n");
  if (key === lastWarned) return;
  lastWarned = key;
  for (const problem of problems) logger.warn(`config ${problem} (skipped)`);
}
