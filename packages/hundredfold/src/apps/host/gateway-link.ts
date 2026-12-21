import type { SpawnSessionInput, SpawnSessionOutcome } from "../../gateway/spawn-session.js";
import { HostVerbError } from "./errors.js";
import type { HostOwner } from "./owner.js";
import type { HostVerb } from "./permissions.js";

/**
 * What a backend needs from a *running* gateway, registered once at boot by each
 * runtime (plugins and apps) — the same shape `work-items/live-events.ts` uses,
 * and for the same reason: the code calling the verbs has no request and no
 * `ApiContext` to thread through it.
 *
 * Null is the honest state in tests and in CLI runs with no server. The members
 * answer it differently on purpose: a notice that nobody can show is dropped,
 * because an app should not fall over for want of a toast, while a spawn or
 * a connector send that cannot happen throws, because silently
 * not doing the thing is the failure a caller must never have to discover for
 * itself.
 */

export type HostNoticeLevel = "info" | "warning" | "error";

/** Mirrors `SpawnSessionOutcome`: a refusal a caller must read, not an exception
 *  the registration seam decides the wording of. */
export type HostConnectorSendOutcome = { ok: true } | { ok: false; error: string };

export interface HostGateway {
  spawnSession: (input: SpawnSessionInput) => Promise<SpawnSessionOutcome>;
  emitNotice: (ownerId: string, message: string, level: HostNoticeLevel) => void;
  sendConnectorMessage: (
    connector: string,
    message: { channel: string; thread?: string; text: string },
  ) => Promise<HostConnectorSendOutcome>;
}

const gateways = new Map<HostOwner["kind"], HostGateway>();

export function setHostGateway(kind: HostOwner["kind"], next: HostGateway | null): void {
  if (next) gateways.set(kind, next);
  else gateways.delete(kind);
}

/** Throws rather than returning null, so every caller that needs the gateway
 *  says why it could not act instead of returning an empty success. */
export function requireHostGateway(kind: HostOwner["kind"], verb: HostVerb): HostGateway {
  const gateway = gateways.get(kind);
  if (!gateway) {
    throw new HostVerbError(verb, "no-gateway", `host.${verb} needs a running gateway, and none is registered in this process`, kind);
  }
  return gateway;
}

export function emitHostNotice(owner: HostOwner, message: string, level: HostNoticeLevel): void {
  const gateway = gateways.get(owner.kind);
  if (!gateway) return;
  try {
    gateway.emitNotice(owner.id, message, level);
  } catch {
    // A broken notification surface is the gateway's bug, and whoever asked for
    // the notice is the wrong place for it to land.
  }
}
