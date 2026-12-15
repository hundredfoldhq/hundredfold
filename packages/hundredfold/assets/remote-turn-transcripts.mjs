// Reads what a remote Claude session spent, on the host that holds its transcripts.
// The gateway pipes this file to `node --input-type=module -` over ssh (src/engines/claude-turn-transcripts.ts), so it is
// never staged and uses nothing but Node. Arguments: <transcript.jsonl> <since, ms since the epoch>.
//
// A transcript runs to hundreds of megabytes, nearly all of it tool output, so it is read here, whole, and only the
// entries that record a model request at or after <since> are printed, cut down to what pricing and the context meter
// read. One per line, as transcript JSONL behind a tag: "main" for the session's own, "sub" for its sub-agents', "call"
// for the log of requests that are in neither. "main" also has the entry that ends each compaction.
//
// The last line is "end" with this host's clock. It is printed only when every file was read to its end, so output
// without it is a partial read, whatever the exit code says.
import fs from "node:fs";
import path from "node:path";

const [transcript, sinceArg] = process.argv.slice(2);
const since = Number(sinceArg);
const CHUNK_BYTES = 4 * 1024 * 1024;

/** Each line of a file, as bytes. Split on the newline byte alone: readline also splits on U+2028, which JSON leaves bare inside a string. */
function* linesOf(file) {
  const fd = fs.openSync(file, "r");
  try {
    let rest = Buffer.alloc(0);
    for (;;) {
      const chunk = Buffer.allocUnsafe(CHUNK_BYTES);
      const read = fs.readSync(fd, chunk, 0, CHUNK_BYTES, null);
      if (read === 0) break;
      const data = rest.length > 0 ? Buffer.concat([rest, chunk.subarray(0, read)]) : chunk.subarray(0, read);
      let start = 0;
      for (let end = data.indexOf(0x0a); end >= 0; end = data.indexOf(0x0a, start)) {
        yield data.subarray(start, end);
        start = end + 1;
      }
      rest = data.subarray(start);
    }
    if (rest.length > 0) yield rest;
  } finally {
    fs.closeSync(fd);
  }
}

/** Print what `pick` takes from each entry of a file written at or after <since>. `mentions` spares parsing the rest. */
function printEntries(tag, file, mentions, pick) {
  for (const line of linesOf(file)) {
    if (!mentions.some((text) => line.includes(text))) continue;
    let entry;
    try { entry = JSON.parse(line.toString("utf-8")); } catch { continue; }
    const at = typeof entry?.timestamp === "number" ? entry.timestamp : Date.parse(entry?.timestamp);
    if (!(at >= since)) continue;
    const picked = pick(entry);
    if (picked) process.stdout.write(`${tag} ${JSON.stringify({ type: entry.type, timestamp: entry.timestamp, ...picked })}\n`);
  }
}

function request(entry, withText) {
  if (entry.type !== "assistant" || !entry.message?.usage) return undefined;
  const { id, model, usage, content } = entry.message;
  const text = withText && Array.isArray(content) ? content.filter((block) => block?.type === "text") : [];
  return { requestId: entry.requestId, message: { id, model, usage, content: text } };
}

function compaction(entry) {
  return entry.type === "system" && entry.subtype === "compact_boundary" ? { subtype: entry.subtype } : undefined;
}

/** An entry of the request log: one request is a chain of them, so each keeps its place in the chain. */
function loggedCall({ uuid, parentUuid, attachment }) {
  const { source, sent, came } = attachment ?? {};
  return {
    uuid, parentUuid,
    attachment: { source, ...(sent ? { sent: { model: sent.model } } : {}), ...(came ? { came: { requestId: came.requestId, usage: came.usage } } : {}) },
  };
}

/** The files beside the transcript whose name ends in `suffix`, written to since <since>, at any depth. */
function sessionFiles(suffix) {
  const dir = path.join(transcript.slice(0, -".jsonl".length), "subagents");
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { recursive: true })
    .filter((name) => name.endsWith(suffix))
    .map((name) => path.join(dir, name))
    .filter((file) => fs.statSync(file).mtimeMs >= since);
}

const found = fs.existsSync(transcript);
if (found) {
  printEntries("main", transcript, ['"usage"', '"compact_boundary"'], (entry) => request(entry, true) ?? compaction(entry));
  for (const file of sessionFiles(".jsonl")) printEntries("sub", file, ['"usage"'], (entry) => request(entry, false));
  for (const file of sessionFiles(".jsonl.record")) printEntries("call", file, ["uuid"], loggedCall);
}
process.stdout.write(`end ${JSON.stringify({ now: Date.now(), found })}\n`);
