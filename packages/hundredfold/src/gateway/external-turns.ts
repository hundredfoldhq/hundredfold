import fs from "node:fs";
import { isAppMessagePrompt } from "../apps/app-message-frame.js";
import { logger } from "../shared/logger.js";
import { EXTERNAL_TURN_META_KEY, getSession, getMessages, insertMessage, updateMessageContent, updateSession, type SessionMessage } from "../sessions/registry.js";
import { notifyParentOfExternalTurn } from "../sessions/callbacks.js";
import { recordMessageEvent, recordReply } from "../sessions/message-events.js";
import { initDb } from "../shared/db.js";
import { comparablePrompt, withoutPlainMarks } from "../shared/plain-prompt.js";
import { withoutPlatformContextRefresh } from "../shared/platform-context-refresh.js";
import { withoutInterruptedPrompts } from "../shared/interrupted-prompts.js";
import { findTranscriptOfSession } from "./session-claude-profile.js";
import type { HookPayload } from "./hook-registry.js";
import type { GatewayEmit } from "../shared/gateway-events.js";
import type { Employee, Session } from "../shared/types.js";
import { withoutBoardReminder } from "../sessions/turn/board-reminder.js";
import { withoutPauseNotice, withoutTrailingNotice } from "../sessions/pause-notice.js";
import { MEMORY_NOTICE_LABEL } from "../memory/instructions.js";
import { withoutLeftBackgroundNote } from "../sessions/left-background-tasks.js";
import { withoutVoiceEnvelope } from "../voice/envelope.js";
import { withoutToneTags } from "../shared/tone-tags.js";
import { isCatchUpFraming } from "../sessions/turn/catch-up-framing.js";
import { isRelayedMessage } from "../sessions/turn/sync-transcript.js";
import { claudeSaidText } from "../engines/claude-progress-notes.js";

/** Marks assistant rows this sync stored, so a voice attachment can tell the engine's own replies from a gateway turn's. */
const EXTERNAL_META = { [EXTERNAL_TURN_META_KEY]: true };

/**
 * External-turn sync: persist turns that happened OUTSIDE a gateway run() —
 * i.e. typed directly into the CLI/xterm PTY view — into the gateway messages
 * DB, so chat mode shows them.
 *
 * Anchor mechanism: `transportMeta.transcriptSyncedThrough` holds the ISO
 * timestamp of the newest transcript entry already persisted by this sync.
 * Each sync reads the Claude transcript tail (entries strictly newer than the
 * anchor), inserts the user+assistant messages in order, and advances the
 * anchor — so a repeated Stop (or a sync racing the on-load safety net) can
 * never double-insert. NOTE: this is deliberately NOT `claudeSyncSince` — that
 * key drives the opposite direction (DB messages → injected into Claude's
 * prompt after a rate-limit engine-override revert) and is consumed/deleted by
 * the next Claude run, so it can't serve as a durable transcript anchor.
 *
 * When the anchor is absent (first external turn for a session), the last DB
 * message's insert time is used instead: every transcript entry of an already-
 * persisted turn predates the DB insert of that turn's final assistant message,
 * so gateway-run history is never re-inserted.
 */
export const TRANSCRIPT_SYNC_META_KEY = "transcriptSyncedThrough";

/**
 * When the newest turn typed straight into the terminal reached the provider,
 * as far as this sync can tell. Kept apart from the anchor above because the
 * anchor moves for a second reason: a gateway turn that failed settles by
 * moving it past whatever that turn left in the transcript, and a turn that
 * died on a login error leaves entries stamped "now" — `/compact`, the refresh
 * prompt, a "Login expired" reply — none of which touched the prompt cache.
 * Reading the anchor as activity made a session whose compaction had just
 * failed look warm, so the retry never compacted it. Only turns this sync
 * persists count here.
 */
export const TRANSCRIPT_ACTIVITY_META_KEY = "transcriptActivityAt";

/** One user/assistant text entry from the transcript tail. */
export interface TranscriptTailEntry {
  role: "user" | "assistant";
  content: string;
  /** Entry's transcript timestamp (epoch ms). */
  timestampMs: number;
  /** Same timestamp, original ISO form (becomes the new anchor). */
  timestampIso: string;
  /**
   * The newest user entry before this one is a prompt the gateway framed for the engine (a hop, an engine switch),
   * written at this time (epoch ms): it is not read as a message, but this entry answers the message that framing
   * carried, which was stored before the framing was written.
   */
  answersFramedPromptAtMs?: number;
}

function isControlText(content: string): boolean {
  const t = content.trim();
  return (
    t.startsWith("<command-name>") ||
    t.startsWith("<local-command-") ||
    t.startsWith("<task-notification>") ||
    isInternalNotificationPrompt(t) ||
    t.startsWith("This session is being continued from a previous conversation")
  );
}

function isInternalNotificationPrompt(content: string): boolean {
  const t = content.trim();
  return (
    (
      (t.startsWith("📩 Agent ") || t.startsWith("📩 Employee ")) &&
      t.includes(" replied in child session ") &&
      t.includes("To read the full reply:")
    ) ||
    (
      (t.startsWith("⚠️ Agent ") || t.startsWith("⚠️ Employee ")) &&
      t.includes(" (child session ") &&
      t.includes(" hit an error and could not finish:")
    ) ||
    (
      t.startsWith("📩 Thread ") &&
      t.includes(" reported back.") &&
      t.includes("To follow up,")
    ) ||
    (
      t.startsWith("⚠️ Thread ") &&
      t.includes(" hit an error.") &&
      t.includes("Tell the operator plainly")
    )
  );
}

const withoutMemoryNotice = (text: string): string => withoutTrailingNotice(text, MEMORY_NOTICE_LABEL);

export function isPersistableClaudeTranscriptEntry(obj: any): boolean {
  if (!obj || typeof obj !== "object") return false;
  const type = obj?.type;
  if (type !== "user" && type !== "assistant") return false;
  if (obj.isSidechain === true || obj.isMeta === true) return false;
  if (obj.sourceToolAssistantUUID || obj.toolUseResult) return false;
  if (obj.promptSource === "system") return false;
  if (obj?.origin?.kind === "task-notification") return false;
  if (obj?.message?.model === "<synthetic>") return false;
  const raw = obj?.message?.content;
  if (typeof raw === "string" && isControlText(raw)) return false;
  return true;
}

/** What an entry reads as: its message, or that it is a prompt the gateway framed for the engine (none of it is a message
 *  someone typed; what it carried, an app's words included, is stored already). */
type TranscriptRead = { role: "user" | "assistant"; content: string } | "framed";

function readTranscriptEntry(obj: any): TranscriptRead | null {
  if (!isPersistableClaudeTranscriptEntry(obj)) return null;
  let content = obj?.message?.content;
  if (Array.isArray(content)) {
    content = content
      .map((b: Record<string, unknown> | null) => (b ? claudeSaidText(b) : ""))
      .join("");
  }
  if (typeof content !== "string" || !content.trim()) return null;
  if (isControlText(content)) return null;
  // The gateway appends the board reminder, a memory notice and a pause notice to the prompt it sends; the session's message is what the sender wrote.
  // The voice envelope sits behind the left-background note, so it comes off second.
  // On a resumed session the platform context refresh stands in front of all of it (spawnPrompt), so it comes off first.
  // The messages an interrupt kept from the engine wrap the prompt inside the left-background note, around the voice envelope.
  if (obj.type === "user") {
    const bare = withoutLeftBackgroundNote(withoutPauseNotice(withoutMemoryNotice(withoutBoardReminder(withoutPlainMarks(withoutPlatformContextRefresh(content))))));
    // A fallback hop, engine switch or lost conversation frames the prompt in a catch-up for the engine (catch-up-framing.ts),
    // behind the left-background note: all of it is the gateway's.
    if (isCatchUpFraming(bare)) return "framed";
    content = withoutVoiceEnvelope(withoutInterruptedPrompts(bare));
  } else content = withoutToneTags(content);
  if (!content.trim()) return null;
  // An app's message sits behind the same wrappers as any prompt, so it is looked for once they are off.
  if (obj.type === "user" && isAppMessagePrompt(content.trim())) return "framed";
  return { role: obj.type, content: content.trim() };
}

export function transcriptEntryText(obj: any): { role: "user" | "assistant"; content: string } | null {
  const read = readTranscriptEntry(obj);
  return read === "framed" ? null : read;
}

/**
 * Parse the user/assistant text entries of a Claude transcript newer than
 * `sinceMs`. Sidechain (sub-agent) and meta entries are skipped; array content
 * is reduced to its text blocks (tool_use/tool_result blocks drop out, exactly
 * like the full-transcript backfill in api.ts). Returns `null` when the file
 * can't be read — callers distinguish "unreadable" from "nothing new".
 */
export function readTranscriptTail(transcriptPath: string, sinceMs: number): TranscriptTailEntry[] | null {
  let raw: string;
  try {
    raw = fs.readFileSync(transcriptPath, "utf-8");
  } catch {
    return null;
  }
  const entries: TranscriptTailEntry[] = [];
  // When the newest user entry so far, read from before the anchor too, is a framed prompt: its timestamp.
  let framedAtMs: number | undefined;
  for (const line of raw.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    let obj: any;
    try { obj = JSON.parse(t); } catch { continue; }
    const iso = obj.timestamp;
    if (typeof iso !== "string") continue;
    const ms = new Date(iso).getTime();
    if (!Number.isFinite(ms)) continue;
    if (ms <= sinceMs && obj.type !== "user") continue;
    const read = readTranscriptEntry(obj);
    if (read && obj.type === "user") framedAtMs = read === "framed" ? ms : undefined;
    if (ms <= sinceMs || !read || read === "framed") continue;
    entries.push({ ...read, timestampMs: ms, timestampIso: iso, ...(framedAtMs !== undefined && read.role === "assistant" ? { answersFramedPromptAtMs: framedAtMs } : {}) });
  }
  return entries;
}

/**
 * Collapse runs of byte-identical adjacent entries (same role + same content)
 * down to their first occurrence. A genuine conversation never contains two
 * identical adjacent turns with no differing turn between them; this shape is
 * produced only by the usage-limit wait-and-retry loop, which re-sends the
 * SAME prompt to the CLI on every probe (rate-limit-handler.ts) — each probe
 * appends another copy of the user turn to the transcript while the assistant
 * turn never lands, so the tail arrives here as N identical user entries.
 * Without this, the tail sync mirrors all N into the messages table in one
 * burst (observed: 355 identical rows). The kept entry retains the FIRST
 * timestamp; the anchor still advances to the last entry's timestamp via the
 * caller, so nothing is re-read on the next sync.
 */
function collapseAdjacentDuplicates(entries: TranscriptTailEntry[]): TranscriptTailEntry[] {
  const out: TranscriptTailEntry[] = [];
  for (const e of entries) {
    const prev = out[out.length - 1];
    if (prev && prev.role === e.role && prev.content === e.content) continue;
    out.push(e);
  }
  return out;
}

function anchorMsFor(session: { transportMeta: unknown }, sessionId: string): number {
  const meta = (session.transportMeta || {}) as Record<string, unknown>;
  const anchorIso = meta[TRANSCRIPT_SYNC_META_KEY];
  if (typeof anchorIso === "string") {
    const ms = new Date(anchorIso).getTime();
    if (Number.isFinite(ms)) return ms;
  }
  // No anchor yet — fall back to the newest DB message's insert time (0 = empty
  // session, i.e. sync the whole transcript, equivalent to a backfill).
  const messages = getMessages(sessionId);
  return messages.length > 0 ? messages[messages.length - 1].timestamp : 0;
}

function setAnchor(sessionId: string, anchorIso: string, opts: { typedTurn: boolean }): void {
  const live = getSession(sessionId);
  if (!live) return;
  const meta = (live.transportMeta && typeof live.transportMeta === "object" && !Array.isArray(live.transportMeta))
    ? { ...(live.transportMeta as Record<string, unknown>) }
    : {};
  meta[TRANSCRIPT_SYNC_META_KEY] = anchorIso;
  if (opts.typedTurn) meta[TRANSCRIPT_ACTIVITY_META_KEY] = anchorIso;
  updateSession(sessionId, {
    transportMeta: meta as any,
    lastActivity: new Date().toISOString(),
  });
}

function latestTranscriptTimestampIso(transcriptPath: string): string | undefined {
  let raw: string;
  try {
    raw = fs.readFileSync(transcriptPath, "utf-8");
  } catch {
    return undefined;
  }
  let latestMs = 0;
  let latestIso: string | undefined;
  for (const line of raw.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    let obj: any;
    try { obj = JSON.parse(t); } catch { continue; }
    const iso = obj?.timestamp;
    if (typeof iso !== "string") continue;
    const ms = new Date(iso).getTime();
    if (!Number.isFinite(ms) || ms <= latestMs) continue;
    latestMs = ms;
    latestIso = iso;
  }
  return latestIso;
}

/** Mark a Claude transcript as already owned by the gateway completion path. */
export function markTranscriptSyncedThrough(sessionId: string, engineSessionId?: string, transcriptPathOverride?: string): void {
  const session = getSession(sessionId);
  if (!session || session.engine !== "claude") return;
  const sid = engineSessionId || session.engineSessionId || undefined;
  const transcriptPath = transcriptPathOverride || (sid ? findTranscriptOfSession(session, sid) : undefined);
  const anchorIso = transcriptPath ? latestTranscriptTimestampIso(transcriptPath) : undefined;
  // The gateway's own completion path: the receipt says whether the engine
  // conversation was filed, so this is not evidence the provider was touched.
  setAnchor(sessionId, anchorIso ?? new Date().toISOString(), { typedTurn: false });
}

function contentCompatible(stored: string, read: string): boolean {
  const persisted = comparablePrompt(stored);
  const transcript = comparablePrompt(read);
  return persisted === transcript || persisted.startsWith(transcript) || transcript.startsWith(persisted);
}

function rolesCompatible(message: SessionMessage, entry: TranscriptTailEntry): boolean {
  if (message.role === entry.role) return true;
  return message.role === "notification" && entry.role === "user" && isInternalNotificationPrompt(entry.content);
}

/**
 * The rows after the message a framed prompt answered: the newest message a turn answers (a user message, or one from
 * another session or an app) stored no later than the framing was written. A message stored since then came after the framing,
 * so it cannot be the one it carried.
 */
function rowsSinceAnsweredMessage(rows: SessionMessage[], framedAtMs: number): SessionMessage[] {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!;
    if (row.timestamp > framedAtMs) continue;
    if (row.role === "user" || isRelayedMessage(row)) return rows.slice(i + 1);
  }
  return rows;
}

function findPersistedSequence(existing: SessionMessage[], entries: TranscriptTailEntry[]): SessionMessage[] | null {
  const recent = existing.filter((m) => !m.partial && m.role !== "thinking").slice(-Math.max(50, entries.length * 4));
  const matched: SessionMessage[] = [];
  let cursor = 0;
  for (const entry of entries) {
    let found: SessionMessage | undefined;
    for (; cursor < recent.length; cursor += 1) {
      const candidate = recent[cursor];
      if (rolesCompatible(candidate, entry) && contentCompatible(candidate.content, entry.content)) {
        found = candidate;
        cursor += 1;
        break;
      }
    }
    if (!found) return null;
    matched.push(found);
  }
  return matched;
}

/**
 * Longest run of TRAILING persisted rows mirroring the LEADING tail entries.
 * Covers the partial overlap `findPersistedSequence` rejects: when the anchor
 * lands older than the assistant entry run() already persisted, the next tail
 * arrives as [already-persisted message, genuinely new message] and the
 * all-or-nothing match returns null, so the insert writes the persisted message
 * a second time.
 *
 * The match must END at the last persisted row. A free-floating longest-prefix
 * match would fire mid-history too: with rows [user "continue", assistant
 * "old"] and a real new turn [user "continue", assistant "new"], it would treat
 * the repeated prompt as already persisted and insert only the reply, dropping
 * the operator's message. End-anchored, that case finds no overlap and takes
 * the normal insert.
 */
function trailingPersistedPrefix(existing: SessionMessage[], entries: TranscriptTailEntry[]): SessionMessage[] {
  const recent = existing.filter((m) => !m.partial && m.role !== "thinking");
  for (let length = Math.min(recent.length, entries.length); length > 0; length -= 1) {
    const candidate = recent.slice(-length);
    const mirrors = candidate.every(
      (m, i) => rolesCompatible(m, entries[i]) && contentCompatible(m.content, entries[i].content),
    );
    if (mirrors) return candidate;
  }
  return [];
}

/** Overwrite each persisted row truncated at an early Stop with its complete transcript text. */
function upgradeTruncatedRows(persisted: SessionMessage[], entries: TranscriptTailEntry[]): void {
  persisted.forEach((row, i) => {
    const entry = entries[i];
    if (row.role === entry.role && entry.content.length > row.content.length) {
      updateMessageContent(row.id, entry.content);
    }
  });
}

/**
 * A Stop handed over by a running gateway turn (foreignToRunningTurn) is synced
 * the moment its hook arrives, and Claude Code writes the transcript lazily: the
 * turn's final assistant entry is often not on disk yet (seen live on 2.1.283,
 * the entry was timestamped ~120 ms before the Stop and landed after
 * it). The unclaimed-Stop timer hides that lag; this path cannot wait, because
 * the running turn's settle moves the anchor past the entry once it lands. So
 * when the tail lacks the Stop's text, take it from the hook payload. Anchoring
 * at "now" is safe: Claude Code is blocked on this Stop hook, so anything not
 * yet flushed belongs to the turn being synced.
 */
function withUnflushedStopText(entries: TranscriptTailEntry[], payload?: HookPayload): TranscriptTailEntry[] {
  const hookText = withoutToneTags(String(payload?.last_assistant_message ?? "")).trim();
  if (!hookText) return entries;
  if (entries.some((e) => e.role === "assistant" && contentCompatible(e.content, hookText))) return entries;
  const now = new Date();
  return [...entries, { role: "assistant", content: hookText, timestampMs: now.getTime(), timestampIso: now.toISOString() }];
}

export interface SyncExternalTurnOptions {
  /** Employee lookup for the parent wake's `alwaysNotify` (the same switch the
   *  settle callback honours). Absent, or returning undefined, means notify. */
  resolveEmployee?: (slug: string) => Employee | undefined;
  /** The running gateway turn has already disowned this Stop: it belongs to a
   *  turn typed into the terminal or a background re-invocation
   *. The run's completion path will NOT persist it, and it moves
   *  the anchor past it, so it must be synced now despite the run. */
  foreignToRunningTurn?: boolean;
}

/**
 * A child session's reply that run() never saw is still a reply its parent is
 * waiting for. Wake the parent the way settleTurn would have, keyed on the sync
 * anchor so a redelivered Stop cannot wake it twice. Fire-and-forget: the sync
 * has already persisted the turn, and the callback module owns retry.
 */
function wakeParentForExternalReply(
  session: Session,
  newest: { role: "user" | "assistant"; content: string } | undefined,
  turnKey: string,
  options?: SyncExternalTurnOptions,
): void {
  if (newest?.role !== "assistant") return;
  const employee = session.employee ? options?.resolveEmployee?.(session.employee) : undefined;
  void notifyParentOfExternalTurn(session, newest.content, turnKey, { alwaysNotify: employee?.alwaysNotify });
}

/**
 * Persist any un-synced transcript tail for a session into the messages DB.
 * Primary trigger: an unclaimed Stop hook (PTY-native turn — no run() in
 * flight). Also callable without a payload as the on-load safety net.
 *
 * Returns the number of messages inserted. Emits `session:external-turn`
 * `{ sessionId }` when anything was persisted (the frontend refetches messages
 * on it). When the newest persisted message is an assistant reply and the
 * session has a parent, the parent is woken exactly as it would have been had
 * the reply settled a gateway turn — Claude Code re-invokes the model after a
 * background subagent finishes, and that continuation's Stop lands here, not in
 * settleTurn; before this the child's final report was persisted to its own
 * chat and the parent slept through it.
 */
export function syncExternalTurn(
  sessionId: string,
  emit: GatewayEmit,
  payload?: HookPayload,
  options?: SyncExternalTurnOptions,
): number {
  const session = getSession(sessionId);
  if (!session) {
    logger.info(`External-turn sync skipped: session ${sessionId} not found`);
    return 0;
  }
  // A run() owns the session — its completion path persists the turn. Unless
  // the run itself said this turn is not its own (see foreignToRunningTurn).
  if (session.status === "running" && !options?.foreignToRunningTurn) return 0;
  // This sync is Claude-transcript-specific. Once the logical session has moved
  // to another engine, an unclaimed old Claude Stop must not append stale rows.
  if (session.engine !== "claude") return 0;

  const engineSessionId =
    (typeof payload?.session_id === "string" && payload.session_id) ||
    session.engineSessionId ||
    undefined;
  const transcriptPath =
    (typeof payload?.transcript_path === "string" && fs.existsSync(payload.transcript_path)
      ? payload.transcript_path
      : undefined) ?? (engineSessionId ? findTranscriptOfSession(session, engineSessionId) : undefined);

  const anchorMs = anchorMsFor(session, sessionId);
  const entries = transcriptPath ? readTranscriptTail(transcriptPath, anchorMs) : null;

  if (entries === null) {
    // Transcript missing/unreadable. Better than dropping the turn: persist the
    // assistant text straight from the hook payload (no user prompt available)
    // and advance the anchor to now so a redelivered Stop can't duplicate it.
    const hookText = withoutToneTags(String(payload?.last_assistant_message ?? "")).trim();
    if (!hookText) return 0;
    // Anchor can't dedup this path (no transcript timestamps) — guard against a
    // redelivered Stop by comparing against the newest persisted message.
    const existing = getMessages(sessionId);
    const newest = existing[existing.length - 1];
    if (newest && newest.role === "assistant" && newest.content === hookText) return 0;
    insertMessage(sessionId, "assistant", hookText, undefined, undefined, undefined, EXTERNAL_META);
    recordReply(sessionId);
    const anchorIso = new Date().toISOString();
    setAnchor(sessionId, anchorIso, { typedTurn: true });
    emit("session:external-turn", { sessionId });
    logger.info(
      `External turn persisted for session ${sessionId} from hook payload (transcript unreadable: ${transcriptPath ?? "not found"})`,
    );
    wakeParentForExternalReply(session, { role: "assistant", content: hookText }, anchorIso, options);
    return 1;
  }
  const synced = options?.foreignToRunningTurn ? withUnflushedStopText(entries, payload) : entries;
  if (synced.length === 0) return 0; // tail already synced — dedup no-op

  // The newest transcript entry is the anchor target regardless of the collapse
  // below: advancing the anchor to a dropped duplicate's (earlier) timestamp
  // would let the next sync re-read the very copies we just discarded.
  const tailAnchorIso = synced[synced.length - 1].timestampIso;
  // Collapse usage-limit retry storms — N byte-identical adjacent turns — to one.
  const tail = collapseAdjacentDuplicates(synced);

  // Reconcile against the trailing DB rows before inserting. The chat run()
  // completion path (manager.ts user prompt + settled assistant) may have
  // ALREADY persisted this exact turn — and, because the Claude harness keeps
  // writing continuation entries ("Continue from where you left off." + more
  // assistant text) with timestamps NEWER than that persist, those entries slip
  // past the timestamp anchor and this sync re-reads the same turn. The settled
  // assistant row is often truncated at an early Stop, so the re-read text is a
  // superset (prefix-compatible). When the trailing rows mirror the tail in role
  // order and are prefix-compatible, UPGRADE them in place (fixes the cutoff)
  // instead of inserting duplicates (fixes the duplication). Otherwise this is a
  // genuine CLI-native turn run() never saw — insert it, minus any leading
  // messages the trailing DB rows already hold.
  const db = initDb();
  const stored = getMessages(sessionId);
  // A reply to a framed prompt has no user entry of its own to anchor it among the stored rows, so a short or repeated
  // reply ("Done.") would match an older one and be lost, or overwrite it. Only the rows since the message it answers count.
  const framedAtMs = tail[0]?.answersFramedPromptAtMs;
  const existing = framedAtMs !== undefined ? rowsSinceAnsweredMessage(stored, framedAtMs) : stored;
  const matchedPersistedTurn = findPersistedSequence(existing, tail);
  if (matchedPersistedTurn) {
    // run() already stored this turn — overwrite any truncated row with the
    // complete transcript text, write no new rows.
    const txn = db.transaction(() => {
      upgradeTruncatedRows(matchedPersistedTurn, tail);
    });
    txn();
    // run() persisted this turn, so it is the gateway's own and its receipt already says whether it reached the provider.
    setAnchor(sessionId, tailAnchorIso, { typedTurn: false });
    emit("session:external-turn", { sessionId });
    logger.info(
      `Reconciled ${tail.length} already-persisted turn message(s) in place for session ${sessionId} (anchor → ${tailAnchorIso}, no duplicates inserted)`,
    );
    return 0;
  }
  // The tail may still OPEN with rows run() already persisted and continue with
  // genuinely new ones. Reconcile that overlap in place and insert only the
  // remainder, or those rows get written a second time.
  const alreadyPersisted = trailingPersistedPrefix(existing, tail);
  const fresh = tail.slice(alreadyPersisted.length);
  // One transaction for the upgrades plus the inserts (mirrors the transcript backfill).
  const txn = db.transaction((items: TranscriptTailEntry[]) => {
    upgradeTruncatedRows(alreadyPersisted, tail);
    for (const e of items) {
      insertMessage(sessionId, e.role, e.content, undefined, undefined, undefined, e.role === "assistant" ? EXTERNAL_META : undefined);
      if (e.role === "assistant") recordReply(sessionId);
      else recordMessageEvent(sessionId, "operatorToAgent"); // typed into the terminal
    }
  });
  txn(fresh);
  // A PTY-native first turn means the DB may not know the engine session yet —
  // adopt it so future resumes/backfills/syncs target the right transcript.
  if (!session.engineSessionId && engineSessionId) {
    updateSession(sessionId, { engineSessionId });
  }
  setAnchor(sessionId, tailAnchorIso, { typedTurn: true });
  emit("session:external-turn", { sessionId });
  logger.info(
    `Synced ${fresh.length} external (CLI-native) message(s) for session ${sessionId} (anchor → ${tailAnchorIso}` +
      `${alreadyPersisted.length > 0 ? `, ${alreadyPersisted.length} already-persisted message(s) reconciled in place` : ""})`,
  );
  wakeParentForExternalReply(session, fresh[fresh.length - 1], tailAnchorIso, options);
  return fresh.length;
}

/**
 * The HookRegistry's unclaimed-Stop consumer. `context.foreignToRunningTurn`
 * comes from HookRegistry.consumeAsUnclaimed: the running gateway turn has
 * disowned the Stop, so the sync must not skip it as "running".
 */
export function createUnclaimedStopSync(
  emit: GatewayEmit,
  options: Omit<SyncExternalTurnOptions, "foreignToRunningTurn"> = {},
): (hundredfoldSessionId: string, payload: HookPayload, context?: { foreignToRunningTurn?: boolean }) => void {
  return (hundredfoldSessionId, payload, context) => {
    try {
      syncExternalTurn(hundredfoldSessionId, emit, payload, { ...options, foreignToRunningTurn: context?.foreignToRunningTurn === true });
    } catch (err) {
      logger.warn(`Unclaimed-Stop sync failed for session ${hundredfoldSessionId}: ${err instanceof Error ? err.message : err}`);
    }
  };
}

/** Sessions with an in-flight on-load tail sync (mirrors backfillInProgress). */
const onLoadSyncInProgress = new Set<string>();

/**
 * On-load safety net: when serving session detail, fire-and-forget a tail sync
 * so a PTY-native turn whose Stop was missed entirely still lands. Cheap in the
 * common case — the transcript's mtime is compared against the anchor BEFORE
 * any parsing, so an untouched transcript costs one stat(). The GET itself is
 * never delayed; the frontend refetches on `session:external-turn`.
 */
export function scheduleOnLoadTailSync(
  sessionId: string,
  emit: GatewayEmit,
  options?: SyncExternalTurnOptions,
): void {
  if (onLoadSyncInProgress.has(sessionId)) return;
  onLoadSyncInProgress.add(sessionId);
  setImmediate(() => {
    try {
      const session = getSession(sessionId);
      if (!session || session.engine !== "claude" || session.status === "running" || !session.engineSessionId) return;
      const transcriptPath = findTranscriptOfSession(session, session.engineSessionId);
      if (!transcriptPath) return;
      const anchorMs = anchorMsFor(session, sessionId);
      try {
        if (fs.statSync(transcriptPath).mtimeMs <= anchorMs) return; // nothing new
      } catch {
        return;
      }
      syncExternalTurn(sessionId, emit, undefined, options);
    } catch (err) {
      logger.warn(`On-load transcript tail sync failed for session ${sessionId}: ${err instanceof Error ? err.message : err}`);
    } finally {
      onLoadSyncInProgress.delete(sessionId);
    }
  });
}
