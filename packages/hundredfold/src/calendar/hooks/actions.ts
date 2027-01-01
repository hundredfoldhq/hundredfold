import { fenceFor, renderTemplate } from "../../board-hooks/template.js";
import { runCommandAction } from "../../board-hooks/command-action.js";
import { runNotifyAction } from "../../board-hooks/actions.js";
import type { ActionOutcome } from "../../board-hooks/types.js";
import type { ApiContext } from "../../gateway/api.js";
import { spawnSession } from "../../gateway/spawn-session.js";
import type { BoardHookConfig, BoardHookSpawn } from "../../shared/board-hooks-config.js";
import { initDb } from "../../shared/db.js";
import { plainOpening } from "../../shared/plain-prompt.js";
import { redactText } from "../../shared/redact.js";
import { carrying } from "../privacy/notice.js";
import { NOBODY_BEHIND, type NoteBehind } from "../privacy/session-people.js";
import type { CalendarHookPayload } from "./payload.js";

/** The actions of a calendar hook: the Todo hooks' own, handed a calendar's payload. */

export type CalendarActionKind = "spawn" | "command" | "notify";
export const CALENDAR_ACTION_ORDER: readonly CalendarActionKind[] = ["spawn", "command", "notify"];

/** The spawn prompt: the rendered template (or a default), then the whole payload in a fenced `json` block. */
export function calendarSpawnPrompt(template: string | undefined, payload: CalendarHookPayload): string {
  const head = template && template.trim()
    ? plainOpening(template, renderTemplate(template, payload))
    : `Calendar hook "${payload.hook}" fired on ${payload.event} for ${payload.owner}: ${payload.summary}.`;
  const body = JSON.stringify(payload, null, 2);
  const fence = fenceFor(body);
  return `${head}\n\n${fence}json\n${body}\n${fence}`;
}

/** What the actions of one firing share: the payload, the private Todos it names, and who is behind it for notes. */
export interface Firing { payload: CalendarHookPayload; named: readonly string[]; noteBehind: NoteBehind }

async function spawn(context: ApiContext, action: BoardHookSpawn, { payload, named, noteBehind }: Firing): Promise<ActionOutcome> {
  const outcome = await spawnSession(context, {
    // Only an employee on its board is ever given a private Todo.
    ...carrying(initDb(), named, calendarSpawnPrompt(action.prompt, payload)),
    employee: action.employee,
    // Started by the gateway by itself: what another owner wrote in a hook is not behind it (the documentation says so).
    behind: NOBODY_BEHIND,
    noteBehind,
    ...(action.engine ? { engine: action.engine } : {}),
    ...(action.model ? { model: action.model } : {}),
    ...(action.effortLevel ? { effortLevel: action.effortLevel } : {}),
    provenance: { source: "hook", sourceRef: `hook:${payload.fireId}` },
  });
  if (!outcome.ok) return { status: "error", error: redactText(outcome.error) };
  const sessionId = outcome.session.id;
  if (outcome.dispatched) return { status: "ok", sessionId };
  return { status: "error", sessionId, error: redactText(outcome.session.lastError ?? "the session was created but could not be started") };
}

export function runCalendarAction(context: ApiContext, hook: BoardHookConfig, kind: CalendarActionKind, firing: Firing): Promise<ActionOutcome> {
  const { payload } = firing;
  if (kind === "spawn") return spawn(context, hook.action.spawn!, firing);
  if (kind === "command") return runCommandAction(hook.action.command!, payload);
  return runNotifyAction(context, hook.action.notify!, payload);
}
