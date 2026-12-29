/**
 * What each of a session's engine conversations was last told of its memory (data-model.md,
 * `session_memory_scope.told`), and what one turn tells the conversation it runs on. It is kept per conversation,
 * since a fallback hop or an engine switch can resume one that last heard something else.
 */
import { createHash } from "node:crypto";
import { initDb } from "../shared/db.js";
import { logger } from "../shared/logger.js";
import type { HundredfoldConfig } from "../shared/types.js";
import { memoryNotice, toldScope } from "./instructions.js";
import type { SessionScope } from "./scope.js";

/** What a change is judged on: the stores, or that there are none. */
function scopeHash({ writeStore, recall, mayName }: Pick<SessionScope, "writeStore" | "recall" | "mayName">): string {
  return createHash("sha256").update(JSON.stringify([writeStore, recall, mayName])).digest("hex").slice(0, 16);
}

/** The hash of a scope with no memory, which was told nothing of how to reach it. */
const NO_MEMORY_HASH = scopeHash({ writeStore: null, recall: [], mayName: [] });

/** Conversation id to hash. Anything that cannot be read is nothing told. */
function readTold(sessionId: string): Record<string, string> {
  try {
    const raw = initDb().prepare("SELECT told FROM session_memory_scope WHERE session_id = ?").pluck().get(sessionId);
    const value: unknown = typeof raw === "string" ? JSON.parse(raw) : null;
    if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  } catch {
    return {};
  }
}

/** The row is there once the session's scope has been asked for, which comes before anything is told. */
function writeTold(sessionId: string, conversationId: string, hash: string): void {
  try {
    const told = JSON.stringify({ ...readTold(sessionId), [conversationId]: hash });
    initDb().prepare("UPDATE session_memory_scope SET told = ? WHERE session_id = ?").run(told, sessionId);
  } catch (error) {
    logger.warn(`Session ${sessionId}: could not record what it was told of its memory: ${error instanceof Error ? error.message : error}`);
  }
}

/** A compaction that moved the conversation to a new id takes what it was told with it. */
export function carryMemoryTold(sessionId: string, from: string, to: string): void {
  const hash = from === to ? undefined : readTold(sessionId)[from];
  if (hash !== undefined) writeTold(sessionId, to, hash);
}

export interface TurnMemoryInput {
  sessionId: string;
  config: HundredfoldConfig;
  /** The turn is an engine command, which reaches the engine as written. */
  command: boolean;
  /** Whether the session has the hundredfold tools. */
  attached: boolean;
}

/**
 * One turn's telling. `prompted` as each system prompt is built, `notice` as each prompt for a conversation is, and
 * `heard` once the turn has settled without a failure.
 */
export class TurnMemory {
  /** What the system prompt's section states. */
  private section: string | undefined;
  /** What the conversation will have heard if the turn settles. */
  private carried: string | undefined;
  private conversation: string | undefined;

  constructor(private readonly turn: TurnMemoryInput) {}

  prompted(): void {
    const scope = toldScope(this.turn.config, this.turn.sessionId);
    this.section = scope ? scopeHash(scope) : undefined;
  }

  /**
   * The notice the prompt for `conversationId` carries, if any. A fresh conversation (no id) is told by the section,
   * and so is one this same turn started (`startedByTurn`), which has no record until the turn settles. Either gets a
   * notice only when the section has been overtaken, as by a change during a usage-limit wait.
   */
  notice(conversationId: string | undefined, startedByTurn = false): string | undefined {
    this.conversation = conversationId;
    const scope = toldScope(this.turn.config, this.turn.sessionId);
    const hash = scope ? scopeHash(scope) : undefined;
    const known = conversationId && !startedByTurn ? readTold(this.turn.sessionId)[conversationId] : this.section;
    if (this.turn.command) {
      // It carries no notice and uses none up: what was told goes with the conversation, on a new id if it moves to one.
      this.carried = known;
      return undefined;
    }
    this.carried = hash;
    if (!scope || hash === known) return undefined;
    const introduce = known === undefined || known === NO_MEMORY_HASH;
    return memoryNotice(scope, introduce ? { attached: this.turn.attached } : undefined);
  }

  /** `conversationId`: the one the engine answered on, when it says. */
  heard(conversationId: string | undefined): void {
    const id = conversationId?.trim() || this.conversation;
    if (id && this.carried !== undefined) writeTold(this.turn.sessionId, id, this.carried);
  }
}
