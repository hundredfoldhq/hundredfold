import crypto from "node:crypto";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { resolveBin } from "../shared/resolve-bin.js";
import type { ArchiveCodec } from "./codec.js";
import { BULK_NAMES, SAVED } from "./coverage.js";
import { SQLITE_SIDECARS } from "./databases.js";

export interface ArchiveContent {
  /** Paths below the root to archive, relative to it. */
  paths: readonly string[];
  /** tar exclude patterns, matched against names that start `./`. */
  excludes: readonly string[];
}

/** A name as an exclude pattern that matches only itself. */
const literal = (name: string): string => name.replace(/[\\*?[\]]/g, "\\$&");

/**
 * The exclude patterns for a home: the bulk inside authored entries, the paths
 * below an entry that are not saved, and each database with its sidecars, which
 * are copied through SQLite instead. A pattern starts `./`, as every entry is
 * named, so it matches in both bsdtar and GNU tar and only from the top.
 */
export function homeExcludes(
  paths: readonly string[], databases: readonly string[], skipped: ReadonlySet<string>,
): string[] {
  const excludes = [...skipped].map((name) => `./${literal(name)}`);
  for (const entry of paths) {
    const rule = Object.hasOwn(SAVED, entry) ? SAVED[entry] : undefined;
    if (!rule) continue;
    excludes.push(...(rule.without ?? []).map((name) => `./${entry}/${name}`));
    if (rule.skipsBulk) excludes.push(...BULK_NAMES.flatMap((name) => [`./${entry}/${name}`, `./${entry}/*/${name}`]));
  }
  for (const database of databases) {
    excludes.push(...["", ...SQLITE_SIDECARS].map((suffix) => `./${literal(database + suffix)}`));
  }
  return excludes;
}

export interface ArchiveResult {
  uncompressedBytes: number;
  compressedBytes: number;
  sha256: string;
}

function archiveArgv(root: string, content: ArchiveContent): string[] {
  if (content.paths.length === 0) throw new Error(`nothing to archive in ${root}`);
  return [
    "-cf", "-", "-C", root,
    ...content.excludes.map((pattern) => `--exclude=${pattern}`),
    ...content.paths.map((entry) => `./${entry}`),
  ];
}

/** tar's messages in English, so they can be read, without changing how it reads file names. */
function tarEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const { LC_ALL, ...rest } = env;
  return { ...rest, ...(LC_ALL ? { LC_CTYPE: LC_ALL } : {}), LC_MESSAGES: "C", LANGUAGE: "" };
}

/**
 * GNU tar exits 1 when a directory gains or loses a file while it is read, which a
 * running instance does all the time. Every file it listed is still whole, so
 * that alone is not a failed archive. A file that changed while being read is.
 */
function onlyDirectoriesChanged(root: string, stderr: string): boolean {
  return stderr.trim().split("\n").every((line) => {
    const name = /tar: (.+): file changed as we read it$/.exec(line)?.[1];
    if (name === undefined) return false;
    try {
      return fs.statSync(path.resolve(root, name)).isDirectory();
    } catch {
      return false;
    }
  });
}

function failed(name: string, code: number | null, stderr: string): Error {
  return new Error(`${name} exited with ${code ?? "a signal"}: ${stderr.trim().split("\n").slice(-3).join("; ")}`);
}

/**
 * Settles an archive promise exactly once.
 *
 * Success needs every part to finish - tar, the compressor and the file - not
 * just the file to close: resolving on the file alone reports a half-written
 * archive as a good one.
 */
function settleOnce(parts: number, cleanup: () => void, resolve: () => void, reject: (error: Error) => void) {
  let settled = false;
  let pending = parts;
  return {
    fail(error: Error): void {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    },
    finished(): void {
      pending -= 1;
      if (pending > 0 || settled) return;
      settled = true;
      resolve();
    },
  };
}

interface ArchivePipeline {
  tar: ChildProcess;
  compressor: ChildProcess;
  output: fs.WriteStream;
  hash: crypto.Hash;
  result: ArchiveResult;
  codec: ArchiveCodec;
  root: string;
}

type Settlement = ReturnType<typeof settleOnce>;

function wireArchive(parts: ArchivePipeline, settle: Settlement): void {
  const { tar, compressor, output, hash, result, codec, root } = parts;
  let tarErrors = "";
  let codecErrors = "";
  let archiveFullyRead = false;
  const truncated = (): Error =>
    new Error(`${codec.id} stopped reading before the archive was complete: ${codecErrors.trim() || "broken pipe"}`);

  tar.stderr!.on("data", (chunk: Buffer) => { tarErrors += chunk.toString(); });
  compressor.stderr!.on("data", (chunk: Buffer) => { codecErrors += chunk.toString(); });
  tar.stdout!.on("data", (chunk: Buffer) => { result.uncompressedBytes += chunk.length; });
  tar.stdout!.on("end", () => { archiveFullyRead = true; });
  compressor.stdout!.on("data", (chunk: Buffer) => {
    result.compressedBytes += chunk.length;
    hash.update(chunk);
  });

  for (const [name, child] of [["tar", tar], ["compressor", compressor]] as const) {
    child.on("error", (error) => settle.fail(new Error(`${name} could not be started: ${error.message}`)));
  }
  tar.on("close", (code) => {
    if (code === 0 || (code === 1 && onlyDirectoriesChanged(root, tarErrors))) return settle.finished();
    settle.fail(failed("tar", code, tarErrors));
  });
  compressor.on("close", (code) => {
    if (code !== 0) return settle.fail(failed(codec.id, code, codecErrors));
    // The compressor cannot finish before tar's output ends, because that end
    // is its own EOF. Reaching here first means it stopped reading early, so
    // the archive is short - and once Node unpipes a broken destination, tar
    // blocks on a stream nothing drains and its exit code never arrives.
    if (!archiveFullyRead) return settle.fail(truncated());
    settle.finished();
  });
  output.on("error", settle.fail);
  output.on("close", settle.finished);

  // An unhandled EPIPE on the pipe into a compressor that has already exited
  // takes the whole process down, turning one bad target into a dead run.
  const pipeError = (error: NodeJS.ErrnoException): void =>
    settle.fail(error.code === "EPIPE" ? truncated() : error);
  tar.stdout!.on("error", pipeError);
  compressor.stdin!.on("error", pipeError);
  tar.stdout!.pipe(compressor.stdin!);
  compressor.stdout!.pipe(output);
}

/**
 * Decodes the archive that was just written and counts what comes out.
 *
 * A codec that reads the whole stream and then writes only part of it leaves
 * tar exiting 0 behind a compressor exiting 0, over a file that is neither
 * empty nor corrupt on its face - nothing in the pipeline can tell that from a
 * good archive. Reading it back can: an archive that does not decode to the
 * bytes tar produced is not a backup, whatever the exit codes said.
 */
function readbackBytes(archive: string, codec: ArchiveCodec): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const decoder = spawn(codec.command, codec.decompressArgs, { stdio: ["pipe", "pipe", "pipe"] });
    let bytes = 0;
    let errors = "";
    let settled = false;
    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      decoder.kill();
      reject(error);
    };

    decoder.stderr!.on("data", (chunk: Buffer) => { errors += chunk.toString(); });
    decoder.stdout!.on("data", (chunk: Buffer) => { bytes += chunk.length; });
    decoder.on("error", (error) => fail(new Error(`${codec.id} could not be started: ${error.message}`)));
    decoder.on("close", (code) => {
      if (code !== 0) return fail(failed(codec.id, code, errors));
      if (settled) return;
      settled = true;
      resolve(bytes);
    });

    // A decoder that gives up on a damaged stream is gone before the file has
    // finished feeding it. Its exit code is the honest report of what happened;
    // the EPIPE behind it would only mask that, so the close handler decides.
    decoder.stdin!.on("error", () => {});
    fs.createReadStream(archive).on("error", fail).pipe(decoder.stdin!);
  });
}

/**
 * Streams `tar` into the codec and straight to disk, so a multi-gigabyte home
 * never lands in memory, and counts both sides of the pipe on the way past -
 * uncompressed bytes are what tells the operator a home is growing, compressed
 * bytes are what fills the disk.
 */
function streamHomeArchive(
  root: string, destination: string, codec: ArchiveCodec, content: ArchiveContent,
): Promise<ArchiveResult> {
  const argv = archiveArgv(root, content);
  return new Promise<ArchiveResult>((resolve, reject) => {
    const tar = spawn(resolveBin("tar"), argv, { stdio: ["ignore", "pipe", "pipe"], env: tarEnvironment() });
    const compressor = spawn(codec.command, codec.compressArgs, { stdio: ["pipe", "pipe", "pipe"] });
    const output = fs.createWriteStream(destination, { mode: 0o600 });
    const hash = crypto.createHash("sha256");
    const result: ArchiveResult = { uncompressedBytes: 0, compressedBytes: 0, sha256: "" };

    const settle = settleOnce(3, () => {
      tar.kill();
      compressor.kill();
      output.destroy();
    }, () => {
      result.sha256 = hash.digest("hex");
      resolve(result);
    }, reject);

    wireArchive({ tar, compressor, output, hash, result, codec, root }, settle);
  });
}

/** Writes one archive and refuses to hand back one that does not decode to
 *  everything tar put into it. */
export async function createHomeArchive(
  root: string,
  destination: string,
  codec: ArchiveCodec,
  content: ArchiveContent,
): Promise<ArchiveResult> {
  const result = await streamHomeArchive(root, destination, codec, content);
  const decoded = await readbackBytes(destination, codec);
  if (decoded !== result.uncompressedBytes) {
    throw new Error(
      `the archive ${codec.id} wrote reads back as ${decoded} of ${result.uncompressedBytes} bytes`,
    );
  }
  return result;
}

/**
 * `-p` keeps each mode as archived, whatever the umask. GNU tar also needs
 * telling to unpack through a folder the target has moved elsewhere and linked,
 * rather than replace the link.
 */
function extractArgv(home: string): string[] {
  const gnu = spawnSync(resolveBin("tar"), ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).stdout?.includes("GNU tar");
  return ["-x", "-p", ...(gnu ? ["--keep-directory-symlink"] : []), "-f", "-", "-C", home];
}

/** Extracts an archive written by {@link createHomeArchive} into `home`. */
export function extractHomeArchive(archive: string, home: string, codec: ArchiveCodec): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const decompressor = spawn(codec.command, codec.decompressArgs, { stdio: ["pipe", "pipe", "pipe"] });
    const tar = spawn(resolveBin("tar"), extractArgv(home), { stdio: ["pipe", "ignore", "pipe"] });
    let errors = "";
    let settled = false;
    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      decompressor.kill();
      tar.kill();
      reject(error);
    };

    for (const child of [decompressor, tar]) child.stderr!.on("data", (chunk: Buffer) => { errors += chunk.toString(); });
    for (const [name, child] of [["decompressor", decompressor], ["tar", tar]] as const) {
      child.on("error", (error) => fail(new Error(`${name} could not be started: ${error.message}`)));
    }
    decompressor.on("close", (code) => { if (code !== 0) fail(failed(codec.id, code, errors)); });
    tar.on("close", (code) => {
      if (code !== 0) return fail(failed("tar", code, errors));
      if (settled) return;
      settled = true;
      resolve();
    });

    fs.createReadStream(archive).pipe(decompressor.stdin);
    decompressor.stdout.pipe(tar.stdin);
  });
}
