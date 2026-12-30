import fs from "node:fs";
import path from "node:path";
import { LOGS_DIR } from "./paths.js";
import { redactText } from "./redact.js";
import { scrubSecretValues } from "./secret-values.js";

const LEVELS = { debug: 0, info: 1, warn: 2, error: 3 } as const;
type LogLevel = keyof typeof LEVELS;

let minLevel: LogLevel = "info";
let writeToStdout = true;
let printLine = (line: string): void => console.log(line);
let logStream: fs.WriteStream | null = null;

// Bound gateway.log growth: an unrotated log grew to 11MB+ and, on a full disk,
// was one of the writers that kept ENOSPC alive. Rotate at a fixed size and keep
// a single previous generation (gateway.log.1) — KISS, no external logrotate.
const MAX_LOG_BYTES = 25 * 1024 * 1024;
let logPath: string | null = null;
let logBytes = 0;

let synchronous = false;

/**
 * Set while a gateway starts. A stream opens its file and writes later, so a start that is
 * killed or exits takes every line with it; written this way each is on disk before the next
 * step.
 */
export function writeLogSynchronously(on: boolean): void {
  synchronous = on;
}

/** Never throws: a log that cannot be written must not stop what it describes. */
function appendNow(file: string, chunk: string): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, chunk);
  } catch {
    /* e.g. ENOSPC */
  }
}

function sizeOf(file: string): number {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

function rotateIfNeeded(file: string, nextChunkBytes: number) {
  if (logBytes + nextChunkBytes <= MAX_LOG_BYTES) return;
  const stream = logStream;
  stream?.end();
  try {
    fs.renameSync(file, `${file}.1`); // overwrites the prior generation
  } catch {
    // e.g. ENOSPC: empty it instead. Not left to the new stream, which opens later and would
    // take the lines appended synchronously until then with it.
    try { fs.truncateSync(file); } catch { /* nothing to empty */ }
  }
  if (stream) logStream = fs.createWriteStream(file, { flags: "a" });
  logBytes = 0;
}

export function configureLogger(opts: {
  level?: string;
  stdout?: boolean;
  file?: boolean;
}) {
  if (opts.level && opts.level in LEVELS) minLevel = opts.level as LogLevel;
  if (opts.stdout !== undefined) writeToStdout = opts.stdout;
  if (opts.file !== false) {
    fs.mkdirSync(LOGS_DIR, { recursive: true });
    logPath = path.join(LOGS_DIR, "gateway.log");
    logBytes = sizeOf(logPath);
    logStream = fs.createWriteStream(logPath, { flags: "a" });
  }
}

/** For a command whose stdout is its answer (`--json`): log lines go to stderr, so nothing else is on stdout. */
export function logToStderr(): void {
  printLine = (line) => console.error(line);
}

export function closeLogger(): Promise<void> {
  const stream = logStream;
  if (!stream) return Promise.resolve();
  logStream = null;
  return new Promise((resolve) => {
    stream.end(() => resolve());
  });
}

function formatLine(level: LogLevel, message: string): string {
  const safeMessage = redactText(scrubSecretValues(message));
  return `${new Date().toISOString()} [${level.toUpperCase()}] ${safeMessage}`;
}

/**
 * Why a start ended early, in gateway.log. Needs no configured logger, for a failure before
 * there is one: a daemon has no terminal, so this file is the only place its reason can go.
 */
export function logStartFailure(message: string): void {
  const file = path.join(LOGS_DIR, "gateway.log");
  const chunk = `${formatLine("error", message)}\n`;
  const bytes = Buffer.byteLength(chunk);
  logBytes = sizeOf(file);
  rotateIfNeeded(file, bytes);
  appendNow(file, chunk);
  logBytes += bytes;
}

function log(level: LogLevel, message: string) {
  if (LEVELS[level] < LEVELS[minLevel]) return;
  const line = formatLine(level, message);
  if (writeToStdout) printLine(line);
  if (!logStream || !logPath) return;
  const chunk = line + "\n";
  const bytes = Buffer.byteLength(chunk);
  rotateIfNeeded(logPath, bytes);
  if (synchronous) appendNow(logPath, chunk);
  else logStream.write(chunk);
  logBytes += bytes;
}

export const logger = {
  /** Whether a debug line would be written: lets a caller skip building one. */
  debugEnabled: () => LEVELS.debug >= LEVELS[minLevel],
  debug: (msg: string) => log("debug", msg),
  info: (msg: string) => log("info", msg),
  warn: (msg: string) => log("warn", msg),
  error: (msg: string) => log("error", msg),
};
