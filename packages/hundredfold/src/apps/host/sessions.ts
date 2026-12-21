import { UNKNOWN_BEHIND } from "../../calendar/privacy/session-people.js";
import type { Session } from "../../shared/types.js";
import { HostVerbError } from "./errors.js";
import { requireHostGateway } from "./gateway-link.js";
import { provenanceRef, type HostOwner } from "./owner.js";
import { assertVerbAllowed } from "./permissions.js";

export interface HostSpawnRequest {
  prompt: string;
  employee?: string;
  engine?: string;
  model?: string;
}

export interface HostSessions {
  spawn(request: HostSpawnRequest): Promise<Session>;
}

export function sessionVerbs(owner: HostOwner): HostSessions {
  return {
    async spawn(request) {
      assertVerbAllowed(owner.id, "sessions.spawn", owner.kind);
      const outcome = await requireHostGateway(owner.kind, "sessions.spawn").spawnSession({
        prompt: request.prompt,
        employee: request.employee ?? null,
        engine: request.engine,
        model: request.model,
        provenance: { source: owner.kind, sourceRef: provenanceRef(owner) },
        // Neither a plugin nor an app is a person the gateway can name: what it starts counts as somebody else once the operator is confirmed.
        behind: UNKNOWN_BEHIND,
      });
      if (!outcome.ok) {
        throw new HostVerbError(
          "sessions.spawn",
          "refused",
          `host.sessions.spawn refused: ${outcome.error}`,
          owner.kind,
        );
      }
      return outcome.session;
    },
  };
}
