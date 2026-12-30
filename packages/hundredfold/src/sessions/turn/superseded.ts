import fs from "node:fs";
import path from "node:path";
import { initDb } from "../../shared/db.js";
import { logger } from "../../shared/logger.js";
import { TMP_DIR } from "../../shared/paths.js";
import { getSession, updateSession } from "../registry.js";
import type { JsonObject, Session } from "../../shared/types.js";

/**
 * Marker a request handler writes when a new user message arrives while a turn
 * is still running: the old turn's answer is no longer wanted, so it settles
 * quietly as interrupted instead of replying over the newer one.
 */
export const SUPERSEDED_TURN_META_KEY = "supersededRunningTurnAt";

function withTransportMeta(session: Session, updates: JsonObject): JsonObject {
  const base =
    session.transportMeta && typeof session.transportMeta === "object" && !Array.isArray(session.transportMeta)
      ? session.transportMeta
      : {};
  return { ...base, ...updates };
}

/** Write the marker: a newer user intent has displaced this session's live turn. */
export function supersedeRunningTurn(session: Session): void {
  updateSession(session.id, {
    transportMeta: withTransportMeta(session, {
      [SUPERSEDED_TURN_META_KEY]: new Date().toISOString(),
    }),
  });
}

export function clearSupersededTurnMeta(sessionId: string): void {
  const session = getSession(sessionId);
  const meta = session?.transportMeta;
  if (!meta || typeof meta !== "object" || Array.isArray(meta) || !(SUPERSEDED_TURN_META_KEY in meta)) return;
  const next = { ...meta };
  delete next[SUPERSEDED_TURN_META_KEY];
  updateSession(sessionId, { transportMeta: next });
}

export function isTurnSuperseded(sessionId: string, turnStartedAt: number): boolean {
  const marker = getSession(sessionId)?.transportMeta?.[SUPERSEDED_TURN_META_KEY];
  if (typeof marker !== "string") return false;
  const markedAt = new Date(marker).getTime();
  return Number.isFinite(markedAt) && markedAt >= turnStartedAt;
}

/**
 * Messages a newer user message displaced before the engine had begun their
 * turn. The engine never recorded them, so the next turn carries them forward;
 * without this they are lost from the engine's context entirely. Each keeps the
 * files it was sent with, which the engine has not read either.
 */
export const UNSEEN_INTERRUPTED_PROMPTS_META_KEY = "unseenInterruptedPrompts";

/** Past this many pile-ups the sender is a stuck client, not a fast typist. */
const MAX_UNSEEN_INTERRUPTED_PROMPTS = 5;

/** `text` is trimmed, and empty for a message sent with files only. */
export type UnseenInterruptedPrompt = { text: string; attachments: string[] };

/** Hold an interrupted message the engine never read, for the next turn to carry. */
export function retainUnseenInterruptedPrompt(sessionId: string, prompt: string, attachments: readonly string[] = []): void {
  const text = prompt.trim();
  const files = [...new Set(attachments)];
  const session = getSession(sessionId);
  if ((!text && files.length === 0) || !session) return;
  const pending = [...readUnseenInterrupted(session), { text, attachments: files }].slice(-MAX_UNSEEN_INTERRUPTED_PROMPTS);
  updateSession(sessionId, {
    transportMeta: withTransportMeta(session, { [UNSEEN_INTERRUPTED_PROMPTS_META_KEY]: pending }),
  });
}

/**
 * The interrupted messages still owed to the engine, oldest first. An entry
 * written before messages kept their files is a bare string: its text, no files.
 */
export function readUnseenInterrupted(session: Session): UnseenInterruptedPrompt[] {
  const held = session.transportMeta?.[UNSEEN_INTERRUPTED_PROMPTS_META_KEY];
  if (!Array.isArray(held)) return [];
  return held.flatMap((entry): UnseenInterruptedPrompt[] => {
    if (typeof entry === "string") return entry.trim() ? [{ text: entry.trim(), attachments: [] }] : [];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
    const { text, attachments } = entry as { text?: unknown; attachments?: unknown };
    const files = Array.isArray(attachments) ? attachments.filter((file): file is string => typeof file === "string" && file.length > 0) : [];
    const trimmed = typeof text === "string" ? text.trim() : "";
    return trimmed || files.length > 0 ? [{ text: trimmed, attachments: files }] : [];
  });
}

/** The texts of held messages, for the wrapper that tells the engine it was interrupted. */
export function unseenInterruptedTexts(held: readonly UnseenInterruptedPrompt[]): string[] {
  return held.map((entry) => entry.text).filter((text) => text.length > 0);
}

/** The files of held messages, oldest first, each once. */
export function unseenInterruptedAttachments(held: readonly UnseenInterruptedPrompt[]): string[] {
  return [...new Set(held.flatMap((entry) => entry.attachments))];
}

/** The files the session's held messages are still owed. */
export function heldFiles(sessionId: string): string[] {
  const session = getSession(sessionId);
  return session ? unseenInterruptedAttachments(readUnseenInterrupted(session)) : [];
}

/** The files any session's held messages are still owed: a duplicated chat is owed what its original is. */
function filesOwedToAnySession(): Set<string> {
  const rows = initDb().prepare("SELECT id FROM sessions WHERE transport_meta LIKE ?")
    .all(`%"${UNSEEN_INTERRUPTED_PROMPTS_META_KEY}"%`) as { id: string }[];
  return new Set(rows.flatMap(({ id }) => heldFiles(id)));
}

/**
 * Remove those of `files` a connector downloaded (into the gateway's tmp directory) that no held message is still
 * owed, in any session. A held one outlives the turn it arrived on, until the turn that carries it has ended.
 * Never throws: when what is owed cannot be read, the files are left where they are.
 */
export function removeSpentDownloads(files: readonly string[]): void {
  const downloads = files.filter((file) => path.resolve(file).startsWith(TMP_DIR + path.sep));
  if (downloads.length === 0) return;
  let owed: Set<string>;
  try {
    owed = filesOwedToAnySession();
  } catch (err) {
    logger.warn(`Kept ${downloads.length} downloaded file(s), as what still needs them could not be read: ${err instanceof Error ? err.message : err}`);
    return;
  }
  for (const file of downloads) {
    if (owed.has(file)) continue;
    try {
      fs.rmSync(file, { force: true });
    } catch {
      // Best effort: a leftover download costs only disk.
    }
  }
}

/** Drop the held messages a turn has now put in front of the engine. */
export function withUnseenInterruptedPromptsCleared(meta: unknown): Record<string, unknown> {
  const base = meta && typeof meta === "object" && !Array.isArray(meta) ? { ...(meta as Record<string, unknown>) } : {};
  delete base[UNSEEN_INTERRUPTED_PROMPTS_META_KEY];
  return base;
}
