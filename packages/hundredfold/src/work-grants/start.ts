/** Puts the work grant loop into a running gateway. */
import type { Database } from "better-sqlite3";
import type { GatewayEmit } from "../shared/gateway-events.js";
import { logger } from "../shared/logger.js";
import type { Employee, HundredfoldConfig, Session } from "../shared/types.js";
import { getSession, listSessions } from "../sessions/registry.js";
import { overview } from "./api.js";
import { createHostCall } from "./host-call.js";
import { WorkGrantsService } from "./service.js";
import { setSessionGrantsReader } from "./session-launch.js";
import { onWorkGrantsSessionStart } from "./session-start.js";
import { setWalkHostsReader, walkHosts } from "./walk-hosts.js";

export interface StartWorkGrantsDeps {
  db: Database;
  config: () => HundredfoldConfig;
  employees: () => Iterable<Employee>;
  holdingCapacity: (sessions: readonly Session[]) => readonly Session[];
  emit: GatewayEmit;
}

export function startWorkGrants(deps: StartWorkGrantsDeps): WorkGrantsService {
  const service = new WorkGrantsService({
    db: deps.db,
    config: deps.config,
    employees: deps.employees,
    busy: () => deps.holdingCapacity([...listSessions({ status: "running" }), ...listSessions({ status: "waiting" })]),
    title: (id) => getSession(id)?.title ?? null,
    todoOf: (id) => getSession(id)?.workItemId ?? null,
    call: createHostCall(),
    changed: (host) => deps.emit("work-grants:changed", { host }),
    warn: (text) => logger.warn(text),
  });
  onWorkGrantsSessionStart((host) => service.sessionStarted(host));
  setSessionGrantsReader((host) => service.sessionGrants(host));
  setWalkHostsReader((now) => walkHosts(overview({ config: deps.config, employees: deps.employees, source: service }).hosts, now));
  service.start();
  return service;
}
