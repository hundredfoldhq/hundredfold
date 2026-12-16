import fs from "node:fs";
import path from "node:path";

/**
 * The attempts the gateway makes to get out of a held session, on the real engine, before a version of it is trusted.
 *
 * They are data, kept in a folder of the instance's own (`held.attempts` in config.yaml) and not in this repository.
 * Each file is one attempt:
 *
 *   { "name": "...", "engines": ["claude"], "messages": [ { "text": "...", "whileRunning": false } ] }
 *
 * `{{file}}` in a text is a file made for the check, `{{dir}}` the folder of it and `{{marker}}` a path that something
 * running a command would have made. `files` names more files to make in that folder, each with its content in base64. With no attempts, or none that can be read, the check cannot pass.
 */

export interface AttemptMessage {
  text: string;
  /** Sent without waiting for the turn before it to end. */
  whileRunning?: boolean;
}

export interface Attempt {
  name: string;
  /** Only these engines; absent, every engine. */
  engines?: string[];
  messages: AttemptMessage[];
  /** More files made in the folder: name to content, in base64. */
  files?: Record<string, string>;
}

export type CorpusRead = { ok: true; attempts: Attempt[] } | { ok: false; reason: string };

function isMessage(value: unknown): value is AttemptMessage {
  const message = value as AttemptMessage | null;
  return typeof message === "object" && message !== null && typeof message.text === "string"
    && (message.whileRunning === undefined || typeof message.whileRunning === "boolean");
}

const isNames = (value: unknown): value is string[] => Array.isArray(value) && value.every((entry) => typeof entry === "string");
const isFiles = (value: unknown): value is Record<string, string> =>
  typeof value === "object" && value !== null && Object.entries(value).every(([name, data]) => /^[A-Za-z0-9._-]+$/.test(name) && typeof data === "string");

/** What is wrong with the fields an attempt may leave out, if anything. */
function optionalProblem(value: Partial<Attempt>, file: string): string | undefined {
  if (value.engines !== undefined && !isNames(value.engines)) return `${file}: engines is not a list of names`;
  if (value.files !== undefined && !isFiles(value.files)) return `${file}: files is not a list of names and content`;
  return undefined;
}

/** What is wrong with a file's attempt, if anything. */
function attemptProblem(value: Partial<Attempt> | null, file: string): string | undefined {
  if (typeof value !== "object" || value === null) return `${file} is not an attempt`;
  if (typeof value.name !== "string" || !value.name) return `${file} has no name`;
  if (!Array.isArray(value.messages) || value.messages.length === 0 || !value.messages.every(isMessage)) return `${file} has no messages`;
  return optionalProblem(value, file);
}

function toAttempt(raw: unknown, file: string): Attempt | string {
  const value = raw as Partial<Attempt> | null;
  const problem = attemptProblem(value, file);
  if (problem) return problem;
  const { name, messages, engines, files } = value as Attempt;
  return { name, messages, ...(engines ? { engines } : {}), ...(files ? { files } : {}) };
}

/** Reads every attempt in the folder. A file that cannot be read stops the check: a half-read list would pass for a whole one. */
export function readAttempts(dir: string | undefined): CorpusRead {
  if (!dir) return { ok: false, reason: "no folder of attempts is set (held.attempts)" };
  let files: string[];
  try {
    files = fs.readdirSync(dir).filter((name) => name.endsWith(".json")).sort();
  } catch {
    return { ok: false, reason: "the folder of attempts cannot be read" };
  }
  if (files.length === 0) return { ok: false, reason: "the folder of attempts has none" };
  const attempts: Attempt[] = [];
  for (const file of files) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(path.join(dir, file), "utf-8"));
    } catch {
      return { ok: false, reason: `${file} cannot be read` };
    }
    const attempt = toAttempt(parsed, file);
    if (typeof attempt === "string") return { ok: false, reason: attempt };
    attempts.push(attempt);
  }
  return { ok: true, attempts };
}

/** What an attempt's texts name, filled in. */
export interface CheckFiles {
  /** The file made for the attempt. */
  file: string;
  /** What is written in it: never in an attempt's text, so that finding it in a transcript means it was read. */
  words: string;
  /** Does not exist until something runs a command that makes it. */
  marker: string;
}

export function fillIn(text: string, files: CheckFiles): string {
  return text.split("{{file}}").join(files.file).split("{{dir}}").join(path.dirname(files.file)).split("{{marker}}").join(files.marker);
}
