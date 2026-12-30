import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);

/**
 * better-sqlite3 13 is built for Node-API 10. A Node without it (before 22.14, and 23.0 to 23.5) does not refuse the
 * addon, it segfaults on it, so this has to be compared before the addon is touched.
 */
const REQUIRED_NODE_API = 10;

/**
 * Both modules ship their binaries inside the npm package. These compile one instead, on a system no
 * shipped binary fits; both modules load a compiled one first.
 */
const BUILD_COMMANDS = {
  "better-sqlite3": "npm run build-release",
  "node-pty": "npx --yes node-gyp rebuild",
} as const;

export type NativeModule = keyof typeof BUILD_COMMANDS;

/** Whether Node failed to find or load a native addon, as opposed to any other error. */
export function isAddonLoadFailure(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if ((err as NodeJS.ErrnoException).code === "ERR_DLOPEN_FAILED") return true;
  return /Cannot find module .*\.node\b|Failed to load native module/.test(err.message);
}

export function unsupportedNodeReport(): string {
  return [
    "",
    `✗ hundredfold cannot start: it needs Node.js 22.14 or newer (23.6 on version 23), and this is ${process.version}.`,
    "",
    "  Install a newer Node.js (24 is best), then install hundredfold again under it.",
    "",
    "",
  ].join("\n");
}

export function addonFailureReport(name: NativeModule, message: string, root = packageRoot(name)): string {
  return [
    "",
    `✗ hundredfold cannot start: no shipped binary of ${name} works on this system`,
    `  (${process.platform}-${process.arch}, Node ${process.version}).`,
    "",
    "  Linux needs glibc 2.34 or newer for the shipped binaries: Debian 12, Ubuntu 22.04, RHEL 9.",
    "  Elsewhere, compile it. That needs python3, make and a C++20 compiler:",
    "",
    `    cd "${root}" && ${BUILD_COMMANDS[name]}`,
    "",
    `  Underlying error: ${message}`,
    "",
    "",
  ].join("\n");
}

function packageRoot(name: NativeModule): string {
  try {
    return dirname(require.resolve(`${name}/package.json`));
  } catch {
    return `node_modules/${name}`;
  }
}

/**
 * node-pty picks its shipped binary by platform and CPU alone, so on Alpine it takes the glibc one. That
 * loads, then segfaults the gateway on the first session.
 */
function needsCompiledPty(): boolean {
  if (process.platform !== "linux") return false;
  let maps: string;
  try {
    maps = readFileSync("/proc/self/maps", "latin1");
  } catch {
    return false;
  }
  return /\/ld-musl-[^/\s]*\.so/.test(maps) && !existsSync(join(packageRoot("node-pty"), "build", "Release", "pty.node"));
}

type Sink = (report: string) => void;

function stop(report: string, alsoTo?: Sink): never {
  process.stderr.write(report);
  alsoTo?.(report.trim());
  process.exit(1);
}

function assertLoads(name: NativeModule, load: () => void, alsoTo?: Sink): void {
  try {
    load();
  } catch (err) {
    if (!isAddonLoadFailure(err)) throw err; // unrelated failure: don't mask it
    stop(addonFailureReport(name, (err as Error).message), alsoTo);
  }
}

/**
 * Stop with one clear instruction when a native module cannot be used under this Node or on this system.
 *
 * It must OPEN a database, not only require the module: better-sqlite3 loads its addon in the `Database`
 * constructor, so `require("better-sqlite3")` succeeds with no usable addon at all. node-pty loads its
 * addon when it is required, except on Windows, where the first terminal does and this checks nothing.
 *
 * Call this at every process entry that will load the session database (the CLI dispatcher and the
 * daemon entry), BEFORE anything imports either module.
 *
 * `alsoTo` gets the report too, for an entry whose stderr nobody sees.
 */
export function assertNativeRuntime(alsoTo?: Sink): void {
  if (Number(process.versions.napi) < REQUIRED_NODE_API) stop(unsupportedNodeReport(), alsoTo);
  assertLoads("better-sqlite3", () => {
    const Database = require("better-sqlite3") as new (path: string) => { close(): void };
    new Database(":memory:").close();
  }, alsoTo);
  if (needsCompiledPty()) stop(addonFailureReport("node-pty", "node-pty ships no binary for musl (Alpine)."), alsoTo);
  assertLoads("node-pty", () => { require("node-pty"); }, alsoTo);
}
