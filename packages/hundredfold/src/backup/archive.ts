import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { resolveBin } from "../shared/resolve-bin.js";
import type { ArchiveCodec } from "./codec.js";

export interface ArchiveSizes {
  uncompressedBytes: number;
  compressedBytes: number;
}

function failed(name: string, code: number | null, stderr: string): Error {
  return new Error(`${name} exited with ${code ?? "a signal"}: ${stderr.trim().split("\n").slice(-3).join("; ")}`);
}

interface Running {
  child: ChildProcess;
  /** Settles once the process is over: with why it failed, if it did. */
  over: Promise<Error | undefined>;
}

function run(name: string, command: string, args: string[], signal?: AbortSignal): Running {
  const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], signal });
  let errors = "";
  child.stderr!.on("data", (chunk: Buffer) => { errors += chunk.toString(); });
  const over = new Promise<Error | undefined>((resolve) => {
    // Being stopped also arrives as an error, while the process is still ending: that is over when it closes.
    child.on("error", (error) => { if (!signal?.aborted) resolve(new Error(`${name} could not be started: ${error.message}`)); });
    child.on("close", (code) => resolve(code === 0 ? undefined : failed(name, code, errors)));
  });
  return { child, over };
}

/** Why a stream ended early, or undefined. Awaited beside the processes, so that none is left to fail unheard. */
const problemOf = (streaming: Promise<unknown>): Promise<Error | undefined> =>
  streaming.then(() => undefined, (error: unknown) => (error instanceof Error ? error : new Error(String(error))));

/**
 * Decodes the archive that was just written and counts what comes out.
 *
 * A codec that reads the whole stream and then writes only part of it exits 0
 * over a file that is neither empty nor corrupt on its face - nothing in the
 * pipeline can tell that from a good archive. Reading it back can: an archive
 * that does not decode to the bytes that went in is not a backup, whatever the
 * exit code said.
 */
async function readbackBytes(archive: string, codec: ArchiveCodec): Promise<number> {
  const decoder = run(codec.id, codec.command, codec.decompressArgs);
  let bytes = 0;
  decoder.child.stdout!.on("data", (chunk: Buffer) => { bytes += chunk.length; });
  const [feeding, exit] = await Promise.all([problemOf(pipeline(fs.createReadStream(archive), decoder.child.stdin!)), decoder.over]);
  // A decoder that gives up on a damaged stream is gone before the file has finished feeding it: its exit is
  // the honest report, and the broken pipe behind it would only mask that.
  const problem = exit ?? (feeding && !isBrokenPipe(feeding) ? feeding : undefined);
  if (problem) throw problem;
  return bytes;
}

const isBrokenPipe = (error: Error): boolean => ["EPIPE", "ERR_STREAM_PREMATURE_CLOSE", "ECONNRESET"].includes((error as NodeJS.ErrnoException).code ?? "");

/**
 * Streams a tar archive through the codec and straight to disk, so a
 * multi-gigabyte home never lands in memory, and counts both sides on the way
 * past - uncompressed bytes are what tells the operator a home is growing,
 * compressed bytes are what fills the disk. Refuses an archive that does not
 * decode to everything put into it.
 */
export async function writeArchive(destination: string, codec: ArchiveCodec, blocks: AsyncIterable<Buffer>): Promise<ArchiveSizes> {
  const sizes: ArchiveSizes = { uncompressedBytes: 0, compressedBytes: 0 };
  async function* counted(): AsyncGenerator<Buffer> {
    for await (const block of blocks) {
      sizes.uncompressedBytes += block.length;
      yield block;
    }
  }
  const compressor = run(codec.id, codec.command, codec.compressArgs);
  compressor.child.stdout!.on("data", (chunk: Buffer) => { sizes.compressedBytes += chunk.length; });
  const [feeding, storing, exit] = await Promise.all([
    problemOf(pipeline(Readable.from(counted(), { highWaterMark: 1 }), compressor.child.stdin!)),
    problemOf(pipeline(compressor.child.stdout!, fs.createWriteStream(destination, { mode: 0o600 }))),
    compressor.over,
  ]);
  // Reading failed, or the disk did: the compressor's own complaint only follows from that.
  if (feeding && !isBrokenPipe(feeding)) throw feeding;
  if (storing) throw storing;
  if (exit) throw exit;
  if (feeding) throw new Error(`${codec.id} stopped reading before the archive was complete`);
  const decoded = await readbackBytes(destination, codec);
  if (decoded !== sizes.uncompressedBytes) {
    throw new Error(`the archive ${codec.id} wrote reads back as ${decoded} of ${sizes.uncompressedBytes} bytes`);
  }
  return sizes;
}

/** Extracts an archive into `folder`, with the installed `tar`: an older snapshot was written by whichever one that was. */
export async function extractHomeArchive(archive: string, folder: string, codec: ArchiveCodec, signal?: AbortSignal): Promise<void> {
  const decompressor = run(codec.id, codec.command, codec.decompressArgs, signal);
  // `-p` keeps each mode as archived, whatever the umask.
  const tar = run("tar", resolveBin("tar"), ["-x", "-p", "-f", "-", "-C", folder], signal);
  tar.child.stdout!.resume();
  const [feeding, passing, unpacked, decoded] = await Promise.all([
    problemOf(pipeline(fs.createReadStream(archive), decompressor.child.stdin!)),
    problemOf(pipeline(decompressor.child.stdout!, tar.child.stdin!)),
    tar.over,
    decompressor.over,
  ]);
  signal?.throwIfAborted();
  const reading = feeding && !isBrokenPipe(feeding) ? feeding : undefined;
  const problem = reading ?? decoded ?? unpacked ?? (passing && !isBrokenPipe(passing) ? passing : undefined);
  if (problem) throw problem;
}
