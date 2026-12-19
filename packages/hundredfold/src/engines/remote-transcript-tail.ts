import { spawn } from "node:child_process";
import { controlSshOpts, gatherFacts, shq } from "./remote-stage.js";
import { logger } from "../shared/logger.js";

/**
 * Follows the transcript of a Claude session running on another host, for the
 * entries that show the running turn took a message in (see
 * `queuedPromptsTakenIn`). A local transcript is polled on this disk; this one is
 * polled on its own, over one ssh that stays open while somebody is waiting.
 *
 * Only what is written after the follow began is sent, and only those entries:
 * the rest of the conversation never crosses. The script ends when its stdin
 * does, so a dropped connection or a closed follow leaves nothing running there.
 */

/** How long a follow may take to begin before the caller goes on without it. */
const FOLLOW_READY_MS = 3_000;
const CONNECT_TIMEOUT_S = 3;

/** Runs on the remote host under `node -e`. Prints `ready` once it knows where the file ends, then each wanted line. */
const FOLLOW_SCRIPT = `
const fs = require("node:fs");
const file = process.argv[1];
let offset = 0;
try { offset = fs.statSync(file).size; } catch {}
console.log("ready");
setInterval(() => {
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const size = fs.fstatSync(fd).size;
    if (size <= offset) return;
    const buf = Buffer.alloc(size - offset);
    fs.readSync(fd, buf, 0, buf.length, offset);
    const end = buf.lastIndexOf(10);
    if (end < 0) return;
    offset += end + 1;
    for (const line of buf.toString("utf8", 0, end).split("\\n")) if (line.includes('"queued_command"')) console.log(line);
  } catch {} finally { if (fd !== undefined) fs.closeSync(fd); }
}, 250);
process.stdin.on("end", () => process.exit(0)).on("error", () => process.exit(0)).resume();
`;

export interface TranscriptFollow {
  /** Resolves once lines written from now on will be seen, or after FOLLOW_READY_MS without that. Never rejects. */
  ready: Promise<void>;
  close: () => void;
}

/** Follow `transcriptPath` on `destination`, handing each batch of whole lines to `onLines`. A host that cannot be reached is logged and reports nothing. */
export function followRemoteTranscript(destination: string, transcriptPath: string, onLines: (text: string) => void): TranscriptFollow {
  let closed = false;
  let end = (): void => {};
  let begun = (): void => {};
  const ready = new Promise<void>((resolve) => { begun = resolve; });
  const giveUp = setTimeout(begun, FOLLOW_READY_MS);
  giveUp.unref?.();
  const fail = (why: string): void => {
    if (!closed) logger.warn(`Could not follow the transcript on ${destination}: ${why}. A message handed to the running turn is confirmed when the turn ends.`);
    begun();
  };

  void gatherFacts(destination, FOLLOW_READY_MS).then(({ nodeBin }) => {
    if (closed) return;
    const child = spawn("ssh", [...controlSshOpts(CONNECT_TIMEOUT_S), "--", destination, `${shq(nodeBin)} -e ${shq(FOLLOW_SCRIPT)} ${shq(transcriptPath)}`], { stdio: ["pipe", "pipe", "ignore"] });
    end = () => { child.stdin.end(); };
    child.stdin.on("error", () => { /* the connection is gone: `close` says so */ });
    child.on("error", (err) => fail(err.message));
    child.on("close", (code) => fail(`ssh exited ${code}`));
    let partial = "";
    child.stdout.setEncoding("utf-8").on("data", (chunk: string) => {
      const text = partial + chunk;
      const cut = text.lastIndexOf("\n");
      partial = text.slice(cut + 1);
      if (cut < 0) return;
      const lines = text.slice(0, cut + 1);
      if (/^ready$/m.test(lines)) begun();
      onLines(lines);
    });
  }).catch((err: unknown) => fail(err instanceof Error ? err.message : String(err)));

  return {
    ready: ready.finally(() => clearTimeout(giveUp)),
    close: () => { closed = true; begun(); end(); },
  };
}
