#!/usr/bin/env node
// A stand-in for the opencode CLI, speaking exactly the surface Hundredfold uses
// (shapes taken from opencode 1.18.31's own OpenAPI document and event stream):
//   serve --port P --hostname H     HTTP API with basic auth, SSE on /event
//   run [...]                       a plain turn (the `run` mode / fallback)
//   attach URL [-s ses]             the TUI as a client
// It models what Hundredfold relies on, as observed on the real server: a prompt is
// posted under a client-supplied message id; each step of the reply is an
// assistant message whose parentID is that id; prompts queue per session and
// run in one busy period; and an abort that lands before a prompt is picked up
// is lost (the prompt then runs anyway).
// Turn behaviour is steered by the prompt text:
//   HANG        the turn runs until aborted
//   SLOWBUSY    the prompt is picked up 500 ms after it is posted
//   SLOWSTART   the session is busy with the prompt for 800 ms before its
//               first reply exists (so a client that subscribes meanwhile
//               sees that reply from its start)
//   SLOW        the answer takes 600 ms
//   STREAMWORDS the reasoning and the answer are written word by word (`message.part.delta`), then complete
//   PERMISSION  the turn asks for a permission and waits (1.5 s at most) for a reply
//   PERMWAIT    the same, but waits a minute: a prompt blocked on a human
//   QUESTION    the turn asks the user a question (unless the prompt turned the
//               question tool off) and waits for it
//   CHILDQ      a sub-session of the turn asks a question and waits for it
//   FAIL        the turn ends with a session.error
//   DRIFT       the stream carries parts in a shape Hundredfold does not know, while
//               the stored message holds the real answer (an API change)
//   NOIDLE      the turn ends with no signal at all on the stream: no final
//               message.updated, no idle status, no session.idle
//   STATUSIDLE  the turn ends with an idle session.status but no session.idle
//   NATIVECOMPACT  opencode compacts the session by itself right after the turn's reply (a `compaction` part,
//               then the summary message), as it does when a reply's context crosses the model's budget;
//               with FILLER too, forty more messages follow, pushing it out of the newest thirty;
//               with SEEDED too, a Hundredfold re-seed is stored right after the summary, as an earlier turn's would have been
//   MULTISTEP   two tool round trips (each its own reply, finish=tool-calls),
//               then the answer — the order real 1.18.31 emits
//   TOOLONLY    one tool round trip, then a final reply with no text
//   NOCOMPLETE  the final reply's completion never reaches the stream (only
//               the session going idle does)
//   EARLIER     the reply goes back to the session's previous request instead
//               (as a real model did with an aborted one still unanswered in
//               the history): it asks a permission, runs a tool round,
//               then answers `earlier:<that request's text>`. Unless the prompt
//               carries a synthetic part saying that request was cancelled
//: then, as the real model did in every live probe, it
//               answers its own prompt as usual. A request Hundredfold recorded on a
//               stopped prompt's metadata is what such a notice quotes.
//   IGNORENOTICE  with EARLIER: take the previous request up even so
//   ORPHAN      the reply is left as a server killed mid-reply leaves it: never
//               completed, no error; the session goes idle
//   CUTOFF      the reply is completed by the provider cutting it off: finish
//               "unknown", no text, no output tokens
//   NARRATE     the reply first says what it is about to do and runs a tool
//               (with ORPHAN: the narration a dropped turn leaves behind)
//   DROPSTREAM  the turn narrates a step, then the host goes away: every event
//               stream it was serving ends and nothing more is delivered
//   FAILSTART   the prompt fails with a session.error before any reply exists
//   GHOSTIDLE   the stream says busy then idle at once, but /session/status
//               keeps the session busy for 1.5 s, and the prompt never runs
//   MIDFAIL     a provider error partway through: a step says something and
//               calls a tool, then the next step's request is refused before
//               its stream starts. The ending is the order real 1.18.32 and
//               1.18.34 emit for a pre-stream 400: session.error, idle, the
//               failed reply's message.updated (completed, error, no finish),
//               idle again. ORDER=<err|idle|msg,...> emits those instead, in
//               the order given. LAGSTORE: the store does not hold the
//               failure yet (the reply stays open there).
//   PROVIDERRETRY   the provider refuses the first request ("Go usage limit
//               exceeded"): a retry status, as real 1.18.35 and 1.19.0 report
//               one, then busy again, and the retried step answers
//   PROVIDERGIVEUP  retries twice, then gives up as real 1.19.0 does:
//               session.error, idle, the reply's message.updated (completed,
//               error, no finish)
//   PROVIDERDROP    a retry status, then the reply closes with nothing written
//               and no error, and the session goes idle
//   PROVIDERWAIT    a retry status whose next attempt is an hour away; the
//               session stays in it until aborted
//   NEWERREPLYIDLE  the first reply closes with nothing written and the
//               session goes idle; 300 ms later it is busy again with a new
//               reply to the same prompt, which answers
//   NEWERREPLYDONE  the first reply finishes "stop" with nothing written; 300 ms
//               later a new reply to the same prompt opens and answers
//   TOOLCHAIN   six tool round trips in a row, each executing 600 ms after 200 ms of model turnaround (the part is `running`, then `completed`),
//               then a final reply: a long turn with a tool boundary every 600 ms. A call that an abort lands
//               in the middle of is recorded in /test/log as `TOOL-CUT-MID-RUN`
//   TOOLFIRST   one tool round trip (finish=tool-calls) before any provider directive,
//               so the trouble lands on the turn's second step
//   TOOLNARRATE as TOOLFIRST, with the tool step also writing narration text
//   COPYAFTERABORT  a retry status an hour off, then the session is aborted (the reply
//               closes with nothing written and no error; idle), and 300 ms later
//               another client posts the prompt's text as a NEW user message, with
//               no Hundredfold metadata, whose reply answers and runs until aborted
// Directives are read from the prompt's own text only, never from a synthetic
// part (which may quote another prompt's directives).
// Test hooks: FAKE_OPENCODE_SERVE_FAIL=1 makes `serve` exit at once;
// FAKE_OPENCODE_VERSION sets the version /global/health reports (default
// 1.18.31, "none" for no version, "v2:<version>" for an OpenCode 2 server:
// every v1 route answers 200 text/html, as its SPA fallback does, and only
// GET /api/info reports the version; FAKE_OPENCODE_API_INFO_DROP=1 drops the
// first /api/info connection unanswered; FAKE_OPENCODE_API_INFO_FAIL=<n> answers
// the first n /api/info requests 503);
// `--version` prints that version as the real CLI does;
// FAKE_OPENCODE_ENV_LOG names a file each `serve`, `run` and `attach` appends
// `<verb> <OPENCODE_DISABLE_FFF or empty>` to;
// FAKE_OPENCODE_STAGED_LOG names a file each `serve` and `run` appends one JSON line to:
// the verb, the staged config file (OPENCODE_CONFIG) as it read at start, and the
// environment variables named by FAKE_OPENCODE_STAGED_ENV (comma separated);
// FAKE_OPENCODE_SESSIONS_FILE names a file, if it exists when `serve` starts, that the session ids are kept in across `serve` processes;
// FAKE_OPENCODE_RUN_LOG names a file each `run` appends its argv to as one JSON line; FAKE_OPENCODE_SERVE_LOG names a file each
// `serve` start appends a line to; FAKE_OPENCODE_CREATE_DELAY_MS delays the
// answer to POST /session; FAKE_OPENCODE_HISTORY_DELAY_MS delays the answer
// to GET /session/<id>/message?limit=N; FAKE_OPENCODE_PATCH_FAIL=1 makes
// PATCH …/part/<id> answer 500, and FAKE_OPENCODE_PATCH_DELAY_MS delays it;
// FAKE_OPENCODE_RESEED_FAIL=<n> answers the first n system-prompt re-seed messages 500;
// FAKE_OPENCODE_SUMMARIZE_DELAY_MS holds POST …/summarize open; FAKE_OPENCODE_BOOTSTRAP_MS
// holds every instance request (all but /global/health and /test/*) until the
// server's first one is that old, as opencode bootstraps its instance on the
// first such request; FAKE_OPENCODE_EVENT_STALL=<n> makes every /event stream
// after the server's first n open but silent (no `server.connected`), as a
// server that bootstrapped and then stopped answering would; GET /test/log returns what the server saw;
// GET /test/info how it was started.
import "./fake-opencode-lifetime.mjs";
import http from "node:http";
import fs from "node:fs";
import { bodyModel, modelsListing, runTurnLines, scenarioMode, serverTurnPlan, takeOutcome } from "./fake-opencode-scenario.mjs";

const argv = process.argv.slice(2);
const verb = argv[0];
const flag = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
// FAKE_OPENCODE_CONFIG_LOG: the same, for the inline config (OPENCODE_CONFIG_CONTENT).
if (process.env.FAKE_OPENCODE_CONFIG_LOG && verb !== "--version") fs.appendFileSync(process.env.FAKE_OPENCODE_CONFIG_LOG, `${verb} ${process.env.OPENCODE_CONFIG_CONTENT ?? ""}\n`);
if (process.env.FAKE_OPENCODE_ENV_LOG && verb !== "--version") fs.appendFileSync(process.env.FAKE_OPENCODE_ENV_LOG, `${verb} ${process.env.OPENCODE_DISABLE_FFF ?? ""}\n`);
if (process.env.FAKE_OPENCODE_STAGED_LOG && (verb === "serve" || verb === "run")) {
  const configPath = process.env.OPENCODE_CONFIG;
  const names = (process.env.FAKE_OPENCODE_STAGED_ENV ?? "").split(",").filter(Boolean);
  fs.appendFileSync(process.env.FAKE_OPENCODE_STAGED_LOG, `${JSON.stringify({
    verb,
    config: configPath && fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, "utf8")) : null,
    env: Object.fromEntries(names.map((name) => [name, process.env[name] ?? null])),
  })}\n`);
}
const emitLine = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);

/** A run turn under a scenario file: the outcome for its `-m` model, as the lines the real CLI prints. */
async function scenarioRun(prompt) {
  const model = flag("-m") ?? "default";
  const sessionID = flag("-s") ?? `ses_run_${(process.env.HUNDREDFOLD_SESSION_ID ?? "fake").slice(0, 8)}`;
  const outcome = takeOutcome({ model, resume: flag("-s"), text: prompt, mode: "run", sessionId: sessionID });
  const { lines, code } = runTurnLines(outcome, { sessionID, model, version: process.env.FAKE_OPENCODE_VERSION });
  for (const line of lines) emitLine(line);
  if (code === null) await new Promise(() => setInterval(() => {}, 1000));
  process.exitCode = code;
}

async function readStdin() {
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  return text;
}

function serve() {
  if (process.env.FAKE_OPENCODE_SERVE_FAIL === "1") {
    process.stderr.write("serve: failing on purpose\n");
    process.exit(3);
  }
  if (process.env.FAKE_OPENCODE_SERVE_LOG) fs.appendFileSync(process.env.FAKE_OPENCODE_SERVE_LOG, `serve ${process.pid}\n`);
  const reported = process.env.FAKE_OPENCODE_VERSION ?? "1.18.31";
  const port = Number(flag("--port"));
  const password = process.env.OPENCODE_SERVER_PASSWORD;
  const log = [];
  const clients = new Set();
  let bootstrapped;
  let eventStreams = 0;
  // id -> { busy, queue, running, messages, pending: Map<requestId, resolve> }
  const sessions = new Map();
  let seq = 0;
  const emptySession = () => ({ busy: false, queue: [], running: null, messages: [], pending: new Map() });
  // FAKE_OPENCODE_SESSIONS_FILE: when the file exists as the server starts, the ids of the sessions a server creates are kept in it,
  // the way opencode keeps its sessions in its data directory, so a server started again (a gateway restart) still knows a session an
  // earlier one made. Their messages are not kept. With no file, each server starts with no sessions at all.
  const sessionsFile = process.env.FAKE_OPENCODE_SESSIONS_FILE && fs.existsSync(process.env.FAKE_OPENCODE_SESSIONS_FILE) ? process.env.FAKE_OPENCODE_SESSIONS_FILE : undefined;
  if (sessionsFile) {
    for (const id of fs.readFileSync(sessionsFile, "utf8").split("\n").filter(Boolean)) {
      sessions.set(id, emptySession());
      seq = Math.max(seq, Number(id.slice(-6)) || 0);
    }
  }
  let config = null;
  try { config = process.env.OPENCODE_CONFIG ? JSON.parse(fs.readFileSync(process.env.OPENCODE_CONFIG, "utf8")) : null; } catch { config = "unreadable"; }
  const info = { pid: process.pid, cwd: process.cwd(), argv, config, hundredfoldSessionId: process.env.HUNDREDFOLD_SESSION_ID ?? null, hasPassword: Boolean(password) };

  const publish = (type, properties) => {
    const data = `data: ${JSON.stringify({ type, properties })}\n\n`;
    for (const res of clients) res.write(data);
  };
  // Ascending, like opencode's own ids.
  const newId = (prefix) => `${prefix}_fake${String(++seq).padStart(6, "0")}`;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const newSession = (parentID) => {
    const id = newId("ses");
    sessions.set(id, emptySession());
    if (sessionsFile) fs.appendFileSync(sessionsFile, `${id}\n`);
    publish("session.created", { sessionID: id, info: { id, ...(parentID ? { parentID } : {}) } });
    return id;
  };
  const setStatus = (id, type, end = "both") => {
    const s = sessions.get(id);
    s.busy = type !== "idle";
    if (end === "none") return;
    publish("session.status", { sessionID: id, status: { type } });
    if (type === "idle" && end === "both") publish("session.idle", { sessionID: id });
  };
  const messageUpdated = (sessionID, message) => publish("message.updated", { sessionID, info: message.info });
  // Store a part on the running reply and put it on the stream (`wire` is what
  // goes out; DRIFT changes the shape there only).
  const part = (sessionID, turn, fields) => {
    const p = { id: newId("prt"), sessionID, messageID: turn.reply.info.id, ...fields };
    const parts = turn.reply.parts;
    const open = parts.findIndex((q) => q.type === p.type && (p.type === "text" || p.type === "reasoning") && !q.time?.end);
    // A part keeps its id as it is written, as the real server's does.
    if (open >= 0) { p.id = parts[open].id; parts[open] = p; }
    else parts.push(p);
    publish("message.part.updated", { sessionID, part: turn.wire(p), time: Date.now() });
    return p;
  };
  // The words of a part the server is still writing, one event each (`message.part.delta`, as 1.x sends them).
  const writeWords = async (sessionID, turn, type, words) => {
    const started = part(sessionID, turn, { type, text: "", time: { start: 1 } });
    for (const word of words) {
      publish("message.part.delta", { sessionID, messageID: turn.reply.info.id, partID: started.id, field: "text", delta: word });
      await sleep(15);
    }
    part(sessionID, turn, { type, text: words.join(""), time: { start: 1, end: 2 } });
  };
  const waitReply = (sessionID, requestId, ms) => new Promise((resolve) => {
    const timer = setTimeout(() => { sessions.get(sessionID)?.pending.delete(requestId); resolve("unanswered"); }, ms);
    sessions.get(sessionID).pending.set(requestId, (v) => { clearTimeout(timer); resolve(v); });
  });

  function newReply(sessionID, turn) {
    turn.reply = { info: { id: newId("msg"), sessionID, role: "assistant", parentID: turn.userId, time: { created: Date.now() } }, parts: [] };
    sessions.get(sessionID).messages.push(turn.reply);
    messageUpdated(sessionID, turn.reply);
    part(sessionID, turn, { type: "step-start" });
  }

  /** One tool round trip as real opencode emits it: the tool, its step-finish,
   *  then the reply completed with finish=tool-calls; the next step is a new reply. */
  function toolRound(sessionID, turn, n) {
    part(sessionID, turn, { type: "tool", callID: `call_${turn.userId}_${n}`, tool: "bash", state: { status: "completed", input: { command: `echo ${n}` }, output: `out-${n}` } });
    part(sessionID, turn, { type: "step-finish", reason: "tool-calls", tokens: { input: 5, output: 1, cache: { read: 0, write: 0 } }, cost: 0.0005 });
    turn.reply.info.time.completed = Date.now();
    turn.reply.info.finish = "tool-calls";
    messageUpdated(sessionID, turn.reply);
    newReply(sessionID, turn);
  }

  /** One tool round trip whose call executes for `ms`; true when an abort cut it off. */
  async function slowToolRound(sessionID, turn, n, ms) {
    const callID = `call_${turn.userId}_${n}`;
    // The model's turnaround before it calls its next tool: the gap an abort at a boundary lands in.
    for (let waited = 0; waited < 200 && !turn.aborted; waited += 20) await sleep(20);
    if (turn.aborted) return true;
    part(sessionID, turn, { type: "tool", callID, tool: "bash", state: { status: "running", input: { command: `sleep ${ms}` }, time: { start: Date.now() } } });
    for (let waited = 0; waited < ms && !turn.aborted; waited += 20) await sleep(20);
    if (turn.aborted) {
      log.push({ method: "FAKE", url: "TOOL-CUT-MID-RUN", body: { callID }, at: Date.now() });
      return true;
    }
    toolRound(sessionID, turn, n);
    return false;
  }

  async function runTurn(sessionID, turn) {
    const { text, body } = turn;
    if (text.includes("SLOWSTART")) await sleep(800);
    if (text.includes("FAILSTART")) {
      publish("session.error", { sessionID, error: { name: "APIError", data: { message: "upstream exploded" } } });
      return;
    }
    newReply(sessionID, turn);
    if (text.includes("DROPSTREAM")) {
      // The host drops mid-turn: a step had already spoken, then every event
      // stream it was serving ends and nothing more arrives.
      part(sessionID, turn, { type: "text", text: "Creating the worktree and inspecting the cron code and tests.", time: { start: 1, end: 2 } });
      for (const res of clients) res.end();
      clients.clear();
      turn.endedItself = true;
      return;
    }
    if (text.includes("NARRATE")) {
      part(sessionID, turn, { type: "text", text: "Let me check the config first.", time: { start: 1, end: 2 } });
      part(sessionID, turn, { type: "tool", callID: `call_${turn.userId}_narrate`, tool: "read", state: { status: "completed", input: { filePath: "config.yaml" }, output: "ok" } });
    }
    if (text.includes("ORPHAN")) return;
    if (text.includes("CUTOFF")) {
      part(sessionID, turn, { type: "step-finish", reason: "unknown", tokens: { input: 5, output: 0, cache: { read: 0, write: 0 } }, cost: 0 });
      turn.cutOff = true;
      return;
    }
    if (text.includes("MIDFAIL")) return midTurnFailure(sessionID, turn);
    if (text.includes("TOOLNARRATE")) part(sessionID, turn, { type: "text", text: "Let me read the file first.", time: { start: 1, end: 2 } });
    if (text.includes("TOOLFIRST") || text.includes("TOOLNARRATE")) toolRound(sessionID, turn, 1);
    if (/PROVIDER|NEWERREPLY|COPYAFTERABORT/.test(text) && await providerTrouble(sessionID, turn)) return;
    if (text.includes("TOOLCHAIN")) {
      for (let n = 1; n <= 6; n++) if (await slowToolRound(sessionID, turn, n, 600)) return;
    }
    if (text.includes("MULTISTEP")) { toolRound(sessionID, turn, 1); toolRound(sessionID, turn, 2); }
    if (text.includes("TOOLONLY")) {
      toolRound(sessionID, turn, 1);
      part(sessionID, turn, { type: "step-finish", reason: "stop", tokens: { input: 5, output: 0, cache: { read: 0, write: 0 } }, cost: 0 });
      return;
    }
    if (text.includes("HANG")) {
      while (!turn.aborted) await sleep(20);
      return;
    }
    if (text.includes("PERMISSION") || text.includes("PERMWAIT")) {
      const id = newId("per");
      publish("permission.asked", { id, sessionID, permission: "bash", patterns: ["*"], metadata: {}, always: [], tool: { messageID: turn.reply.info.id, callID: "call_1" } });
      const reply = await waitReply(sessionID, id, text.includes("PERMWAIT") ? 60_000 : 1500);
      if (turn.aborted) return;
      part(sessionID, turn, { type: "tool", callID: `call_${turn.userId}`, tool: "bash", state: { status: "completed", input: { command: "echo hi" }, output: `permission:${reply}` } });
    }
    if (text.includes("QUESTION") && body.tools?.question !== false) {
      const id = newId("que");
      publish("question.asked", { id, sessionID, questions: [{ question: "which?" }] });
      const reply = await waitReply(sessionID, id, 1500);
      part(sessionID, turn, { type: "text", text: `question:${reply}`, time: { start: 1, end: 2 } });
    }
    if (text.includes("CHILDQ")) {
      const child = newSession(sessionID);
      const id = newId("que");
      publish("question.asked", { id, sessionID: child, questions: [{ question: "which?" }] });
      const reply = await waitReply(child, id, 1500);
      part(sessionID, turn, { type: "text", text: `child-question:${reply}`, time: { start: 1, end: 2 } });
    }
    if (text.includes("SLOW")) await sleep(600);
    if (turn.aborted) return;
    const users = sessions.get(sessionID).messages.filter((m) => m.info.role === "user");
    const earlier = users[users.findIndex((m) => m.info.id === turn.userId) - 1];
    const earlierText = earlier?.parts.filter((p) => !p.synthetic).map((p) => p.text).join("") ?? "none";
    const earlierRequest = earlier?.parts.find((p) => typeof p.metadata?.request === "string")?.metadata.request ?? earlierText;
    const toldCancelled = turn.notices.some((n) => n.includes(earlierRequest));
    if (text.includes("EARLIER") && (!toldCancelled || text.includes("IGNORENOTICE"))) {
      const id = newId("per");
      publish("permission.asked", { id, sessionID, permission: "external_directory", patterns: ["/etc/*"], metadata: {}, always: [], tool: { messageID: turn.reply.info.id, callID: "call_read" } });
      const reply = await waitReply(sessionID, id, 1500);
      part(sessionID, turn, { type: "tool", callID: "call_read", tool: "read", state: { status: "completed", input: { filePath: "/etc/hostname" }, output: `permission:${reply}` } });
      part(sessionID, turn, { type: "step-finish", reason: "tool-calls", tokens: { input: 5, output: 1, cache: { read: 0, write: 0 } }, cost: 0.0005 });
      turn.reply.info.time.completed = Date.now();
      turn.reply.info.finish = "tool-calls";
      messageUpdated(sessionID, turn.reply);
      newReply(sessionID, turn);
      part(sessionID, turn, { type: "text", text: `earlier:${earlierText}`, time: { start: 1, end: 2 } });
      part(sessionID, turn, { type: "step-finish", reason: "stop", tokens: { input: 10, output: 2, cache: { read: 5, write: 0 } }, cost: 0.001 });
      return;
    }
    if (text.includes("FAIL")) {
      publish("session.error", { sessionID, error: { name: "APIError", data: { message: "upstream exploded" } } });
      turn.reply.info.error = { name: "APIError", data: { message: "upstream exploded" } };
      return;
    }
    // STREAMWORDS: the reasoning and then the answer are written word by word, as a live model's are.
    if (text.includes("STREAMWORDS")) {
      await writeWords(sessionID, turn, "reasoning", ["Let ", "me ", "think."]);
      await writeWords(sessionID, turn, "text", ["Streaming ", "the ", "answer."]);
    } else part(sessionID, turn, { type: "text", text: "partial", time: { start: 1 } });
    if (!text.includes("STREAMWORDS")) part(sessionID, turn, {
      type: "text",
      text: `answer:${turn.shown ?? text}${body.model ? ` model=${body.model.providerID}/${body.model.modelID}` : ""}${body.agent ? ` agent=${body.agent}` : ""}`,
      time: { start: 1, end: 2 },
    });
    part(sessionID, turn, { type: "step-finish", reason: "stop", tokens: { input: 10, output: 2, cache: { read: 5, write: 0 } }, cost: 0.001 });
    // The stored message carries its usage too, as the real server's does:
    // system prompt and tools included, cached or not.
    turn.reply.info.tokens = { input: 1200, output: 2, cache: { read: 20000, write: 600 } };
    if (text.includes("NATIVECOMPACT")) nativeCompaction(sessionID, text);
  }

  /** opencode compacting the session by itself, as it does once a reply's context crosses the model's budget
   *  (1.19): right after the reply that did, a user message with an automatic `compaction` part, answered by
   *  the summary. The stream says so as it stores each. */
  function nativeCompaction(sessionID, text) {
    const s = sessions.get(sessionID);
    const userId = newId("msg");
    const user = { info: { id: userId, sessionID, role: "user", time: { created: Date.now() } }, parts: [{ id: newId("prt"), type: "compaction", auto: true, messageID: userId, sessionID }] };
    s.messages.push(user);
    messageUpdated(sessionID, user);
    publish("message.part.updated", { sessionID, part: user.parts[0], time: Date.now() });
    const summary = {
      info: { id: newId("msg"), sessionID, role: "assistant", parentID: userId, summary: true, mode: "compaction", cost: 0.002, finish: "stop", tokens: { input: 1500, output: 300, cache: { read: 0, write: 0 } }, time: { created: Date.now(), completed: Date.now() } },
      parts: [{ id: newId("prt"), type: "text", text: "## Objective\n- summary" }],
    };
    s.messages.push(summary);
    messageUpdated(sessionID, summary);
    // Enough later messages that the compaction is out of the newest few dozen.
    if (text.includes("FILLER")) {
      for (let i = 0; i < 40; i++) {
        const id = newId("msg");
        s.messages.push({ info: { id, sessionID, role: "user", time: { created: Date.now() } }, parts: [{ id: newId("prt"), type: "text", text: `filler ${i}`, messageID: id, sessionID }] });
      }
    }
    if (text.includes("SEEDED")) {
      const seedId = newId("msg");
      s.messages.push({ info: { id: seedId, sessionID, role: "user", time: { created: Date.now() } }, parts: [{ id: newId("prt"), type: "text", text: "seed", synthetic: true, metadata: { hundredfold: "context-reseed" }, messageID: seedId, sessionID }] });
    }
  }

  /** The PROVIDER* and NEWERREPLY* directives. True when the turn is over. */
  async function providerTrouble(sessionID, turn) {
    const { text } = turn;
    const retry = (attempt, inMs) => publish("session.status", {
      sessionID,
      status: { type: "retry", attempt, message: turn.limitMessage ?? "Go usage limit exceeded", next: Date.now() + inMs },
    });
    const closeEmpty = (finish) => {
      turn.reply.info.time.completed = Date.now();
      turn.reply.info.tokens = { input: 0, output: 0, cache: { read: 0, write: 0 } };
      if (finish) turn.reply.info.finish = finish;
      messageUpdated(sessionID, turn.reply);
    };
    if (text.includes("PROVIDERWAIT")) {
      retry(1, 3_600_000);
      while (!turn.aborted) await sleep(20);
      return true;
    }
    for (let attempt = 1; attempt <= (text.includes("PROVIDERGIVEUP") ? 2 : 1) && !text.includes("NEWERREPLY"); attempt++) {
      retry(attempt, 100);
      await sleep(100);
      if (!text.includes("PROVIDERDROP")) setStatus(sessionID, "busy");
    }
    if (text.includes("PROVIDERGIVEUP")) {
      const error = { name: "APIError", data: { message: turn.limitMessage ?? "Go usage limit exceeded", statusCode: 429, isRetryable: true } };
      turn.reply.info.error = error;
      turn.reply.info.time.completed = Date.now();
      turn.endedItself = true;
      publish("session.error", { sessionID, error });
      setStatus(sessionID, "idle");
      messageUpdated(sessionID, turn.reply);
      return true;
    }
    if (text.includes("PROVIDERDROP")) {
      closeEmpty();
      turn.endedItself = true;
      setStatus(sessionID, "idle");
      return true;
    }
    if (text.includes("NEWERREPLYIDLE")) {
      closeEmpty();
      setStatus(sessionID, "idle");
      await sleep(300);
      setStatus(sessionID, "busy");
      newReply(sessionID, turn);
    }
    if (text.includes("COPYAFTERABORT")) {
      retry(1, 3_600_000);
      await sleep(100);
      closeEmpty();
      setStatus(sessionID, "idle");
      await sleep(300);
      postCopyOfPrompt(sessionID, turn);
      setStatus(sessionID, "busy");
      newReply(sessionID, turn);
      while (!turn.aborted) await sleep(20);
      return true;
    }
    if (text.includes("NEWERREPLYDONE")) {
      closeEmpty("stop");
      await sleep(300);
      newReply(sessionID, turn);
    }
    return false;
  }

  /** COPYAFTERABORT: another client posts the prompt's text parts again, without
   *  metadata, and the turn's next reply answers that copy. */
  function postCopyOfPrompt(sessionID, turn) {
    const userId = newId("msg");
    const parts = (turn.body.parts ?? []).filter((p) => p.type === "text")
      .map((p) => ({ id: newId("prt"), type: "text", text: p.text, messageID: userId, sessionID }));
    const user = { info: { id: userId, sessionID, role: "user", time: { created: Date.now() } }, parts };
    sessions.get(sessionID).messages.push(user);
    messageUpdated(sessionID, user);
    for (const p of parts) publish("message.part.updated", { sessionID, part: p, time: Date.now() });
    turn.userId = userId;
  }

  /** MIDFAIL: the turn ends itself, in the order its prompt asks for. */
  function midTurnFailure(sessionID, turn) {
    part(sessionID, turn, { type: "text", text: "Let me verify x before y.", time: { start: 1, end: 2 } });
    toolRound(sessionID, turn, 1);
    const error = { name: "APIError", data: { message: 'Bad Request: {"model":"mock-model"}', statusCode: 400, isRetryable: false } };
    if (!turn.text.includes("LAGSTORE")) {
      turn.reply.info.error = error;
      turn.reply.info.time.completed = Date.now();
    }
    turn.endedItself = true;
    const emit = {
      err: () => publish("session.error", { sessionID, error }),
      idle: () => setStatus(sessionID, "idle"),
      msg: () => messageUpdated(sessionID, turn.reply),
    };
    for (const step of (turn.text.match(/ORDER=([a-z,]+)/)?.[1] ?? "err,idle,msg,idle").split(",")) emit[step]();
  }

  /** Run the session's queued prompts, one busy period for all of them. */
  async function pump(sessionID) {
    const s = sessions.get(sessionID);
    if (s.running || !s.queue.length) return;
    let end = "both";
    setStatus(sessionID, "busy");
    while (s.queue.length) {
      const turn = s.queue.shift();
      s.running = turn;
      await runTurn(sessionID, turn);
      if (turn.reply && !turn.text.includes("ORPHAN") && !turn.endedItself) {
        turn.reply.info.time.completed = Date.now();
        if (!turn.aborted && !turn.reply.info.error) turn.reply.info.finish = turn.cutOff ? "unknown" : "stop";
        if (!turn.text.includes("NOIDLE") && !turn.text.includes("NOCOMPLETE")) messageUpdated(sessionID, turn.reply);
      }
      s.running = null;
      end = turn.text.includes("NOIDLE") || turn.endedItself ? "none" : turn.text.includes("STATUSIDLE") ? "status" : "both";
      if (turn.aborted) s.queue.length = 0;
    }
    setStatus(sessionID, "idle", end);
  }

  let apiInfoDropped = false;
  let apiInfoFailed = 0;
  let reseedFailed = 0;
  const server = http.createServer(async (req, res) => {
    const expected = password ? `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` : undefined;
    if (expected && req.headers.authorization !== expected) {
      res.writeHead(401).end("unauthorized");
      return;
    }
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const json = raw ? JSON.parse(raw) : {};
    const url = req.url ?? "";
    if (reported.startsWith("v2:")) {
      // OpenCode 2: /api/* only; everything else is the web UI's fallback page.
      if (url === "/api/info" && process.env.FAKE_OPENCODE_API_INFO_DROP === "1" && !apiInfoDropped) {
        // Drops the first /api/info connection without an answer.
        apiInfoDropped = true;
        req.socket.destroy();
        return;
      }
      if (url === "/api/info" && apiInfoFailed < Number(process.env.FAKE_OPENCODE_API_INFO_FAIL ?? 0)) {
        apiInfoFailed++;
        res.writeHead(503).end("unavailable");
        return;
      }
      if (url === "/api/info") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ version: reported.slice(3) }));
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<!doctype html><html><body>opencode</body></html>");
      return;
    }
    if (url !== "/global/health" && !url.startsWith("/test/")) {
      bootstrapped ??= new Promise((resolve) => setTimeout(resolve, Number(process.env.FAKE_OPENCODE_BOOTSTRAP_MS ?? 0)));
      await bootstrapped;
    }
    if (url !== "/event" && !url.startsWith("/test/")) log.push({ method: req.method, url, body: json, at: Date.now() });
    const send = (value, status = 200) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(value === undefined ? "" : JSON.stringify(value));
    };
    if (url === "/event") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      if (eventStreams++ >= Number(process.env.FAKE_OPENCODE_EVENT_STALL ?? Infinity)) {
        req.on("close", () => res.end());
        return;
      }
      res.write(`data: ${JSON.stringify({ type: "server.connected", properties: {} })}\n\n`);
      clients.add(res);
      req.on("close", () => clients.delete(res));
      return;
    }
    if (url === "/global/health") return send({ healthy: true, ...(reported === "none" ? {} : { version: reported }) });
    if (url === "/test/info") return send(info);
    if (url === "/test/log") return send(log);
    if (url === "/session" && req.method === "POST") {
      const delay = Number(process.env.FAKE_OPENCODE_CREATE_DELAY_MS ?? 0);
      if (delay > 0) await new Promise((r) => setTimeout(r, delay));
      return send({ id: newSession() });
    }
    if (url === "/session/status") {
      return send(Object.fromEntries([...sessions].filter(([, s]) => s.busy).map(([id]) => [id, { type: "busy" }])));
    }
    let m = url.match(/^\/session\/([^/?]+)\/message(?:\?limit=(\d+))?$/);
    if (m && req.method === "GET") {
      const delay = m[2] ? Number(process.env.FAKE_OPENCODE_HISTORY_DELAY_MS ?? 0) : 0;
      if (delay > 0) await new Promise((r) => setTimeout(r, delay));
      const s = sessions.get(decodeURIComponent(m[1]));
      // `limit` is the newest that many, oldest first, as on the real server.
      return s ? send(m[2] ? s.messages.slice(-Number(m[2])) : s.messages) : send({ name: "NotFoundError" }, 404);
    }
    m = url.match(/^\/session\/([^/]+)\/message\/([^/]+)$/);
    if (m && req.method === "GET") {
      const message = sessions.get(decodeURIComponent(m[1]))?.messages.find((x) => x.info.id === decodeURIComponent(m[2]));
      return message ? send(message) : send({ name: "NotFoundError" }, 404);
    }
    m = url.match(/^\/session\/([^/]+)\/message\/([^/]+)\/part\/([^/]+)$/);
    if (m && req.method === "PATCH") {
      if (process.env.FAKE_OPENCODE_PATCH_FAIL === "1") return send({ name: "UnknownError" }, 500);
      const delay = Number(process.env.FAKE_OPENCODE_PATCH_DELAY_MS ?? 0);
      if (delay > 0) await new Promise((r) => setTimeout(r, delay));
      const message = sessions.get(decodeURIComponent(m[1]))?.messages.find((x) => x.info.id === decodeURIComponent(m[2]));
      const index = message?.parts.findIndex((q) => q.id === decodeURIComponent(m[3])) ?? -1;
      if (index < 0) return send({ name: "NotFoundError" }, 404);
      // The body is the whole part, as on the real server.
      message.parts[index] = { ...json, id: message.parts[index].id, messageID: message.info.id, sessionID: message.info.sessionID };
      publish("message.part.updated", { sessionID: message.info.sessionID, part: message.parts[index], time: Date.now() });
      return send(message.parts[index]);
    }
    m = url.match(/^\/session\/([^/]+)\/abort$/);
    if (m) {
      const id = decodeURIComponent(m[1]);
      const s = sessions.get(id);
      if (s?.compacting) s.compacting.aborted = true;
      // Only a prompt already running can be aborted; one still waiting to be
      // picked up is not (the real server loses such an abort too).
      if (s?.running && !s.running.aborted) {
        s.running.aborted = true;
        s.running.reply.info.error = { name: "MessageAbortedError", data: { message: "aborted" } };
        publish("session.error", { sessionID: id, error: s.running.reply.info.error });
        // A permission the aborted prompt was waiting on goes with it.
        for (const [requestId, resolve] of s.pending) { s.pending.delete(requestId); resolve("aborted"); }
      }
      return send(true);
    }
    m = url.match(/^\/session\/([^/]+)\/summarize$/);
    if (m && req.method === "POST") {
      // Compaction (1.18.32): answers `true` once the summary is stored — a
      // user message with a `compaction` part, answered by an assistant message
      // with summary:true. FAKE_OPENCODE_SUMMARIZE_DELAY_MS holds it open; an
      // abort meanwhile fails it.
      const id = decodeURIComponent(m[1]);
      const s = sessions.get(id);
      if (!s) return send({ name: "NotFoundError", data: { message: `Session not found: ${id}` } }, 404);
      if (!json.providerID || !json.modelID) return send({ name: "BadRequest" }, 400);
      const compaction = { aborted: false };
      s.compacting = compaction;
      s.busy = true;
      const delay = Number(process.env.FAKE_OPENCODE_SUMMARIZE_DELAY_MS ?? 20);
      const deadline = Date.now() + delay;
      while (Date.now() < deadline && !compaction.aborted) await new Promise((r) => setTimeout(r, 10));
      s.busy = false;
      s.compacting = null;
      if (compaction.aborted) return send({ name: "MessageAbortedError" }, 500);
      const userId = newId("msg");
      s.messages.push({ info: { id: userId, sessionID: id, role: "user", time: { created: Date.now() } }, parts: [{ id: newId("prt"), type: "compaction" }] });
      s.messages.push({
        // The summarizing call reads the conversation, not the system prompt
        // and tools (live, 1.18.32: 1.5k input against a 21.9k context).
        info: { id: newId("msg"), sessionID: id, role: "assistant", parentID: userId, summary: true, mode: "compaction", cost: 0.002, finish: "stop", tokens: { input: 1500, output: 300, cache: { read: 0, write: 0 } }, time: { created: Date.now(), completed: Date.now() } },
        parts: [{ id: newId("prt"), type: "text", text: "## Objective\n- summary" }],
      });
      return send(true);
    }
    m = url.match(/^\/session\/([^/]+)\/message$/);
    if (m && req.method === "POST") {
      // Only the `noReply` form Hundredfold uses: store the user message, answer none.
      const id = decodeURIComponent(m[1]);
      const s = sessions.get(id);
      if (!s) return send({ name: "NotFoundError" }, 404);
      if (json.noReply !== true) return send({ error: "fake: only noReply messages" }, 400);
      if ((json.parts ?? []).some((p) => p.metadata?.hundredfold === "context-reseed") && reseedFailed++ < Number(process.env.FAKE_OPENCODE_RESEED_FAIL ?? 0)) return send({ name: "UnknownError" }, 500);
      const userId = newId("msg");
      const parts = (json.parts ?? []).map((p) => ({ id: newId("prt"), ...p, messageID: userId, sessionID: id }));
      const user = { info: { id: userId, sessionID: id, role: "user", time: { created: Date.now() }, ...(json.model ? { model: json.model } : {}) }, parts };
      s.messages.push(user);
      return send(user);
    }
    m = url.match(/^\/session\/([^/]+)\/prompt_async$/);
    if (m) {
      const id = decodeURIComponent(m[1]);
      const s = sessions.get(id);
      if (!s) return send({ name: "NotFoundError", data: { message: `Session not found: ${id}` } }, 404);
      const promptText = (json.parts ?? []).filter((p) => !p.synthetic).map((p) => p.text ?? "").join("");
      // With a scenario file the prompt's words steer nothing: the scenario's outcome for this model does.
      const plan = scenarioMode() ? serverTurnPlan({ model: bodyModel(json), resume: id, text: promptText }) : undefined;
      const text = plan ? plan.directive : promptText;
      const notices = (json.parts ?? []).filter((p) => p.synthetic).map((p) => p.text ?? "");
      const userId = json.messageID ?? newId("msg");
      // Stored as posted, metadata and synthetic flags included, as the real server does.
      const parts = (json.parts ?? []).map((p) => ({ id: newId("prt"), ...p, messageID: userId, sessionID: id }));
      const user = { info: { id: userId, sessionID: id, role: "user", time: { created: Date.now() } }, parts };
      s.messages.push(user);
      messageUpdated(id, user);
      const wire = text.includes("DRIFT") ? (p) => ({ ...p, type: `${p.type}-v2` }) : (p) => p;
      send(undefined, 204);
      if (text.includes("GHOSTIDLE")) {
        setStatus(id, "busy");
        setStatus(id, "idle");
        s.busy = true;
        setTimeout(() => { s.busy = false; }, 1500);
        return;
      }
      setTimeout(() => {
        s.queue.push({ userId, text, shown: plan ? promptText : undefined, limitMessage: plan?.limitMessage, notices, body: json, wire, aborted: false });
        void pump(id);
      }, text.includes("SLOWBUSY") ? 500 : 10);
      return;
    }
    m = url.match(/^\/(permission|question)\/([^/]+)\/(reply|reject)$/);
    if (m) {
      const requestId = decodeURIComponent(m[2]);
      for (const s of sessions.values()) {
        const resolve = s.pending.get(requestId);
        if (resolve) { s.pending.delete(requestId); resolve(m[3] === "reject" ? "rejected" : json.reply); }
      }
      return send(true);
    }
    if (url === "/tui/select-session") return send(true);
    return send({ error: "not found" }, 404);
  });
  server.listen(port, flag("--hostname") ?? "127.0.0.1");
  // FAKE_OPENCODE_EXIT_MS: how long it takes to end when told to, said in the serve log.
  const { FAKE_OPENCODE_EXIT_MS: exitMs, FAKE_OPENCODE_SERVE_LOG: serveLog } = process.env;
  process.on("SIGTERM", () => {
    if (!exitMs) process.exit(0);
    setTimeout(() => {
      if (serveLog) fs.appendFileSync(serveLog, `ended ${process.pid}\n`);
      process.exit(0);
    }, Number(exitMs));
  });
}

if (verb === "--version") {
  // As the real CLIs print it: 1.x bare, OpenCode 2 as `opencode v<version>`.
  const reported = process.env.FAKE_OPENCODE_VERSION ?? "1.18.31";
  if (reported.startsWith("v2:")) process.stdout.write(`opencode v${reported.slice(3)}\n`);
  else if (reported !== "none") process.stdout.write(`${reported}\n`);
} else if (verb === "serve") {
  serve();
} else if (verb === "run") {
  const prompt = await readStdin();
  if (process.env.FAKE_OPENCODE_RUN_LOG) fs.appendFileSync(process.env.FAKE_OPENCODE_RUN_LOG, `${JSON.stringify(argv)}\n`);
  if (scenarioMode()) await scenarioRun(prompt);
  else emitLine({ type: "text", sessionID: flag("-s") ?? "ses_plain", part: { type: "text", text: `plain:${prompt}` } });
} else if (verb === "models" && scenarioMode()) {
  process.stdout.write(`${modelsListing(argv.includes("--verbose"))}\n`);
} else if (verb === "attach") {
  process.stdout.write(`ATTACHED ${flag("-s") ?? "none"} pw=${process.env.OPENCODE_SERVER_PASSWORD ? "yes" : "no"}\r\n`);
  process.stdin.on("data", (d) => process.stdout.write(`TYPED ${JSON.stringify(String(d))}\r\n`));
  setInterval(() => {}, 1000);
} else {
  process.stderr.write(`fake opencode: unsupported ${argv.join(" ")}\n`);
  process.exit(2);
}
