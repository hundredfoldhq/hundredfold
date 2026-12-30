import { isRemoteTarget, validateDestination } from "../shared/remote-target.js";
import type { Employee } from "../shared/types.js";
import { LOCAL_HOST, workGrantsHostKey, type WorkGrantsConfig } from "./config.js";

export interface WorkGrantsHost {
  host: string;
  label: string;
}

/** An employee whose destination would not be refused by ssh: the org loader has said so already for a loaded one. */
const reachable = (employee: Employee): boolean =>
  isRemoteTarget(employee) && !validateDestination(employee.remoteHost.trim(), employee.remoteUser?.trim() ?? "");

/** The gateway's machine, every host an employee runs on, and every host the config names. */
export function workGrantsHosts(config: { workGrants?: WorkGrantsConfig | null }, employees: Iterable<Employee>): WorkGrantsHost[] {
  const remote = new Set([...employees].filter(reachable).map((employee) => workGrantsHostKey(employee)));
  for (const host of Object.keys(config.workGrants?.hosts ?? {})) remote.add(host);
  remote.delete(LOCAL_HOST);
  return [{ host: LOCAL_HOST, label: "This machine" }, ...[...remote].sort().map((host) => ({ host, label: host }))];
}
