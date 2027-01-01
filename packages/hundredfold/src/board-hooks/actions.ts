import { inheritMarks } from "../calendar/privacy/marks.js";
import { carrying } from "../calendar/privacy/notice.js";
import { NOBODY_BEHIND } from "../calendar/privacy/session-people.js";
import { spawnSession } from "../gateway/spawn-session.js";
import { markedWriterOf } from "../gateway/starter.js";
import type { ApiContext } from "../gateway/api.js";
import type { BoardHookNotify, BoardHookSpawn } from "../shared/board-hooks-config.js";
import { initDb } from "../shared/db.js";
import { logger } from "../shared/logger.js";
import { redactText } from "../shared/redact.js";
import { linkSession } from "../work-items/store.js";
import { commentOfEventId } from "./payload.js";
import { renderSpawnPrompt, renderTemplate } from "./template.js";
import type { ActionOutcome, HookPayload } from "./types.js";

export { runCommandAction } from "./command-action.js";

/** Start the hook's session: no parent (its callback must not wake the actor), hook provenance, the full payload in the prompt. */
export async function runSpawnAction(context: ApiContext, spawn: BoardHookSpawn, payload: HookPayload): Promise<ActionOutcome> {
  const outcome = await spawnSession(context, {
    ...briefOf(spawn, payload),
    employee: spawn.employee,
    // Judged where the Todo is before it came here: a person's own employee only on its person's personal board (call C83).
    starter: { kind: "hook" },
    // Started by the gateway by itself: what another owner wrote in a hook is not behind it (the documentation says so).
    behind: NOBODY_BEHIND,
    ...(spawn.engine ? { engine: spawn.engine } : {}),
    ...(spawn.model ? { model: spawn.model } : {}),
    ...(spawn.effortLevel ? { effortLevel: spawn.effortLevel } : {}),
    title: `Hook ${payload.hook}: ${payload.todo.id}`,
    provenance: { source: "hook", sourceRef: `hook:${payload.fireId}` },
  });
  if (!outcome.ok) return { status: "error", error: redactText(outcome.error) };
  const sessionId = outcome.session.id;
  linkHookSession(payload, sessionId);
  if (outcome.dispatched) return { status: "ok", sessionId };
  return { status: "error", sessionId, error: redactText(outcome.session.lastError ?? "the session was created but could not be started") };
}

/**
 * The prompt the hook's session starts on, and the marks its row is written with (FR-078): the Todo's board, and, where the
 * payload carries a comment's words, those of the session that wrote them.
 */
function briefOf(spawn: BoardHookSpawn, payload: HookPayload): ReturnType<typeof carrying> {
  const db = initDb();
  const brief = carrying(db, [payload.todo.id], renderSpawnPrompt(spawn.prompt, payload));
  const comment = commentOfEventId(payload.eventId);
  const wordsOf = comment && markedWriterOf(db, comment);
  if (!wordsOf) return brief;
  return {
    prompt: brief.prompt,
    onCreated: (sessionId) => {
      brief.onCreated(sessionId);
      inheritMarks(db, wordsOf, sessionId);
    },
  };
}

/**
 * Link the hook's session to the Todo that fired it, so the Todo lists it (its sessions, the link event) and the
 * session names the Todo (the chat inspector). The link is a consultation: the session acts on the Todo but does not
 * take it on, so it never counts as the Todo's executor (status, Dispatch, the self-review ban). A refused link (a
 * scoped employee on another department's Todo) leaves the session running, unlinked, and says so in the log.
 */
function linkHookSession(payload: HookPayload, sessionId: string): void {
  try {
    linkSession(payload.todo.id, sessionId, `hook:${payload.hook}`, "consult", { via: "hook", hook: payload.hook });
  } catch (error) {
    logger.warn(`board hook ${payload.hook}: could not link session ${sessionId} to ${payload.todo.id}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Post the rendered, redacted text through the configured connector. */
export async function runNotifyAction(context: ApiContext, notify: BoardHookNotify, payload: object): Promise<ActionOutcome> {
  const connector = context.connectors.get(notify.connector);
  if (!connector) return { status: "error", error: `no connector "${notify.connector}" is configured` };
  const target = { channel: String(notify.channel), ...(notify.thread != null ? { thread: String(notify.thread) } : {}) };
  await connector.sendMessage(target, redactText(renderTemplate(notify.text, payload)));
  return { status: "ok" };
}
