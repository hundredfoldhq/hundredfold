import { HUNDREDFOLD_HOME_IDENTITY } from "../shared/paths.js";
import { recordedByAnotherHome, startupGatewayPids, type GatewayInfo } from "./gateway-info.js";
import { isOwnPidOrThread, isRecordedProcess } from "./recorded-process.js";
import { readProcessHundredfoldHome } from "./process-env-home.js";

export { readProcessHundredfoldHome, type ProcessHundredfoldHomeLookup } from "./process-env-home.js";

/**
 * A live process whose environment names a different home than `identity`. A gateway
 * and every PTY it spawns carry their home in their environment, so a pid recorded in a
 * copied home's gateway.json or PID file is recognisably another instance's.
 */
export function pidBelongsToAnotherHome(pid: number, identity: string = HUNDREDFOLD_HOME_IDENTITY): boolean {
  const owner = readProcessHundredfoldHome(pid);
  return owner.status === "found" && owner.identity !== identity;
}

/**
 * The pids a booting gateway may treat as orphans of its own previous run. A
 * gateway.json written by another home — the home was copied from a running instance —
 * names that instance's live gateway and sessions, as does any pid whose environment
 * names another home, and none of them is ours to signal.
 *
 * Nor is a number alone enough: the record outlives a crash, and after a reboot its pids
 * belong to whatever started since, this gateway's own threads included. A pid is returned
 * only when its process is shown to be the recorded one, so a record from a build that
 * stored no identities reaps nothing.
 */
export function reapableGatewayPids(
  info: Partial<GatewayInfo> | null | undefined,
  identity: string = HUNDREDFOLD_HOME_IDENTITY,
  currentPid = process.pid,
): number[] {
  if (recordedByAnotherHome(info, identity)) return [];
  return startupGatewayPids(info, currentPid).filter((pid) =>
    !isOwnPidOrThread(pid) && isRecordedProcess(info, pid) && !pidBelongsToAnotherHome(pid, identity));
}
