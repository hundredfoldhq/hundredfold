/** Set the Todo a session started on as its turn starts, while memory is on (plan M4). */
import { initDb } from "../shared/db.js";
import { logger } from "../shared/logger.js";
import { memoryOn } from "../shared/memory-config.js";
import type { HundredfoldConfig } from "../shared/types.js";
import { pinnedTodo } from "./scope.js";

/** It never fails the turn: a session not pinned here is pinned when memory is next asked about it. */
export function pinMemoryTodo(config: HundredfoldConfig, sessionId: string): void {
  if (!memoryOn(config)) return;
  try {
    pinnedTodo(initDb(), sessionId);
  } catch (error) {
    logger.warn(`Session ${sessionId}: could not set the Todo its memory follows: ${error instanceof Error ? error.message : error}`);
  }
}
