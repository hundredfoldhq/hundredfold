import { connectorVerbs, type HostConnectors } from "./connectors.js";
import { cronVerbs, type HostCron } from "./cron.js";
import { employeeVerbs, type HostEmployees } from "./employees.js";
import { emitHostNotice, type HostNoticeLevel } from "./gateway-link.js";
import { knowledgeVerbs, type HostKnowledge } from "./knowledge.js";
import { noteVerbs, type HostNotes } from "./notes.js";
import type { HostOwner } from "./owner.js";
import { assertVerbAllowed } from "./permissions.js";
import { sessionVerbs, type HostSessions } from "./sessions.js";
import { todoVerbs, type HostTodos } from "./todos.js";

/**
 * The typed verb tier as gateway code sees it: an app's `ctx.host` and a plugin
 * backend's `host`, over the gateway's own in-process functions rather than over
 * HTTP.
 *
 * Inside this process the HTTP hop would be wrong twice: it would need a token
 * to call the gateway it is already running in, and it would turn one
 * transactional write into a request that can fail halfway. The delegation
 * transaction composes its writes in-process for the same reason.
 *
 * One module per domain, each one passing the permission gate before it acts. A
 * verb that skipped the gate would be a verb no policy could ever refuse.
 */

export type { HostTodoDraft } from "./todos.js";
export type { HostSpawnRequest } from "./sessions.js";
export type { HostNoteDraft } from "./notes.js";
export type { ConnectorMessage } from "./connectors.js";
export type { CronJobSummary } from "./cron.js";
export type { HostOwner } from "./owner.js";

export interface Host {
  todos: HostTodos;
  sessions: HostSessions;
  employees: HostEmployees;
  notes: HostNotes;
  connectors: HostConnectors;
  cron: HostCron;
  knowledge: HostKnowledge;
  /** Say something on the dashboard. Never throws: a dropped notice is not
   *  worth taking a background task down over. */
  notify(message: string, level?: HostNoticeLevel): void;
}

export function createHost(owner: HostOwner): Host {
  return {
    todos: todoVerbs(owner),
    sessions: sessionVerbs(owner),
    employees: employeeVerbs(owner),
    notes: noteVerbs(owner),
    connectors: connectorVerbs(owner),
    cron: cronVerbs(owner),
    knowledge: knowledgeVerbs(owner),

    notify(message, level = "info") {
      assertVerbAllowed(owner.id, "notify", owner.kind);
      emitHostNotice(owner, message, level);
    },
  };
}
