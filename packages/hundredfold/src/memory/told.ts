/**
 * What each of a session's engine conversations was last told of its memory (data-model.md,
 * `session_memory_scope.told`), and what one turn tells the conversation it runs on. It is kept per conversation,
 * since a fallback hop or an engine switch can resume one that last heard something else.
 */
import { createHash } from "node:crypto";
import { isQuickSession } from "../sessions/quick-preset.js";
import { getSession } from "../sessions/registry.js";
import { initDb } from "../shared/db.js";
import { logger } from "../shared/logger.js";
import type { HundredfoldConfig } from "../shared/types.js";
import { memoryNotice, toldMemory } from "./instructions.js";
import type { SessionScope } from "./scope.js";

/** Opens the record of a conversation that was told the session is marked. */
const MARKED = "m:";

type Judged = Pick<SessionScope, "writeStore" | "recall" | "mayName" | "marked" | "closed">;

const storesHash = ({ writeStore, recall, mayName }: Judged): string =>
  createHash("sha256").update(JSON.stringify([writeStore, recall, mayName])).digest("hex").slice(0, 16);

/** What a change is judged on: the stores, or that there are none. */
/** Said only when it is closed, so that what every other conversation was told stays as it was recorded. */
const scopeHash = (scope: Judged): string => `${scope.marked ? MARKED : ""}${scope.closed ? "closed:" : ""}${storesHash(scope)}`;

/** The stores' hash of a scope with no memory, which was told nothing of how to reach it. */
const NO_MEMORY_HASH = storesHash({ writeStore: null, recall: [], mayName: [], marked: false, closed: false });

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
function writeTold(sessionId: string, told: Record<string, string>): void {
  try {
    initDb().prepare("UPDATE session_memory_scope SET told = ? WHERE session_id = ?").run(JSON.stringify(told), sessionId);
  } catch (error) {
    logger.warn(`Session ${sessionId}: could not record what it was told of its memory: ${error instanceof Error ? error.message : error}`);
  }
}

/** A compaction may have left out of the conversation what it was told, so its next turn tells it again. */
export function forgetMemoryTold(sessionId: string, conversationIds: ReadonlyArray<string | undefined>): void {
  const told = readTold(sessionId);
  const kept = Object.fromEntries(Object.entries(told).filter(([id]) => !conversationIds.includes(id)));
  if (Object.keys(kept).length < Object.keys(told).length) writeTold(sessionId, kept);
}

/**
 * What Claude Code is given back after a compaction of its own, which only its hook tells of (compaction-reminder.ts):
 * the line that says what applies now and how to reach memory. It does not wait for the record of what the session was
 * told, which is written as a turn settles: the turn that first tells it can be the one compacted. Nothing for a quick
 * side session, which is told nothing of memory.
 */
export function memoryAfterCompaction(config: HundredfoldConfig, sessionId: string): string | undefined {
  const session = getSession(sessionId);
  if (!session || isQuickSession(session)) return undefined;
  const told = toldMemory(config, sessionId);
  return told ? memoryNotice(told, { introduce: { attached: true }, newlyMarked: true }) : undefined;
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
    const told = toldMemory(this.turn.config, this.turn.sessionId);
    this.section = told ? scopeHash(told.scope) : undefined;
  }

  /**
   * The notice the prompt for `conversationId` carries, if any. A fresh conversation (no id) is told by the section,
   * and so is one this same turn started (`startedByTurn`), which has no record until the turn settles. Either gets a
   * notice only when the section has been overtaken, as by a change during a usage-limit wait.
   */
  notice(conversationId: string | undefined, startedByTurn = false): string | undefined {
    this.conversation = conversationId;
    const told = toldMemory(this.turn.config, this.turn.sessionId);
    const hash = told ? scopeHash(told.scope) : undefined;
    const known = this.known(conversationId, startedByTurn);
    if (this.turn.command) {
      // It carries no notice and uses none up. A conversation that it moves to a new id, as `/clear` does, begins empty.
      this.carried = conversationId ? undefined : known;
      return undefined;
    }
    this.carried = hash;
    if (!told || hash === known) return undefined;
    const introduce = known === undefined || known.replace(MARKED, "") === NO_MEMORY_HASH;
    return memoryNotice(told, {
      ...(introduce ? { introduce: { attached: this.turn.attached } } : {}),
      newlyMarked: !known?.startsWith(MARKED),
    });
  }

  /** What the conversation last heard: its own record, or the section for one that has none yet. */
  private known(conversationId: string | undefined, startedByTurn: boolean): string | undefined {
    return conversationId && !startedByTurn ? readTold(this.turn.sessionId)[conversationId] : this.section;
  }

  /** `conversationId`: the one the engine answered on, when it says. `compacted`: the turn was a compaction of it. */
  heard(conversationId: string | undefined, compacted = false): void {
    const id = conversationId?.trim() || this.conversation;
    if (compacted) forgetMemoryTold(this.turn.sessionId, [id, this.conversation]);
    else if (id && this.carried !== undefined) writeTold(this.turn.sessionId, { ...readTold(this.turn.sessionId), [id]: this.carried });
  }
}
