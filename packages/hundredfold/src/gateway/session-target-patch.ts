import type { GatewayEmit } from "../shared/gateway-events.js";
import type { HundredfoldConfig, JsonObject, Session } from "../shared/types.js";
import { leftTranscriptOf } from "../sessions/left-transcript.js";
import { getSession, switchSessionTarget, type SwitchSessionTargetOptions } from "../sessions/registry.js";
import { recordSwitchNotice, type LastSwitch } from "../sessions/switch-notice.js";
import { chargeAccountStart } from "../sessions/account-pin.js";
import { resolveSwitchTarget, staysInSlot, type SwitchResolution, type SwitchTargetView } from "../sessions/switch-target.js";

/**
 * The operator's switch of an existing session's engine or Claude profile
 * (`PUT|PATCH /api/sessions/:id`): resolve the target, refuse while a turn is in flight,
 * write it through `switchSessionTarget` with a history pointer, and record the switch.
 * The route keeps everything else (title, fallback fields, model/effort without a move).
 */

/** The `profile` field: a declared account's name, or null (the session's own login). Undefined when absent. */
export function parseProfileField(raw: unknown): { ok: true; profile: string | null | undefined } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, profile: raw };
  if (typeof raw !== "string") return { ok: false, error: "profile must be a string, or null for the session's own login" };
  return { ok: true, profile: raw.trim() };
}

export type TargetPatchResult =
  /** Nothing moved. `transportMeta` is the meta the session should be left with when the request still changes it (a balancer pick dropped), for the route to write with the rest of the patch. */
  | { kind: "none"; transportMeta?: NonNullable<Session["transportMeta"]> }
  | { kind: "refused"; error: string }
  | { kind: "switched"; session: Session };

export interface TargetPatchInput {
  session: Session;
  config: HundredfoldConfig;
  emit: GatewayEmit;
  body: { engine?: string; profile?: string | null; model?: unknown; effortLevel?: unknown };
  /** A turn is running, waiting or queued: nothing may move the session meanwhile. */
  busy: boolean;
}

/** The record of an operator's switch, with the left transcript read while the row still names it. */
function operatorSwitchRecord(session: Session, config: HundredfoldConfig, own: SwitchTargetView, target: SwitchTargetView): LastSwitch {
  const leftTranscript = leftTranscriptOf(session, config);
  return {
    at: new Date().toISOString(),
    by: "operator",
    from: own,
    to: target,
    applied: true,
    carryOver: "transcript-pointer",
    ...(leftTranscript ? { leftTranscript } : {}),
  };
}

/** What `switchSessionTarget` writes for a resolved target: the profile only when the request named one or the balancer picked one, and the balancer's record as the resolution decided it (set, cleared or left). */
function switchWrite(body: TargetPatchInput["body"], resolved: Extract<SwitchResolution, { ok: true }>, lastSwitch: LastSwitch): SwitchSessionTargetOptions {
  const { target, accountPick, remoteAccountPin, ownLogin } = resolved;
  return {
    engine: target.engine,
    ...(body.profile !== undefined || accountPick ? { claudeConfigDir: target.claudeConfigDir } : {}),
    model: target.model,
    effortLevel: target.effortLevel,
    leftConversation: "park",
    sync: "pointer",
    lastSwitch: lastSwitch as unknown as JsonObject,
    ...(accountPick === undefined ? {} : { accountPick }),
    ...(ownLogin === undefined ? {} : { ownLogin }),
    ...(remoteAccountPin === undefined ? {} : { remoteAccountPin }),
  };
}

/**
 * A request that leaves the session in its slot (a session the balancer pinned onto its own login, told to run on that login
 * unbalanced with `profile: null`): nothing moves, but the balancer's record goes and the own-login marker is written, or the session
 * would go on resolving against the chain its pick came from and read as balanced. The route writes the returned meta with the rest
 * of the request, so a model or effort sent with it still applies. It is not held while a turn runs: only a start or a switch writes a
 * pick, so nothing re-creates one, but a turn that settles afterwards may write back the meta it started with, which undoes this request
 * (the state before it, with no billing effect) rather than the other way round.
 */
function stayingMeta(session: Session, resolved: Extract<SwitchResolution, { ok: true }>): TargetPatchResult {
  const held = (session.transportMeta ?? {}) as JsonObject;
  const transportMeta = { ...held };
  if (resolved.accountPick === null) delete transportMeta.accountPick;
  if (resolved.ownLogin === true) transportMeta.ownLogin = true;
  else if (resolved.ownLogin === false) delete transportMeta.ownLogin;
  return JSON.stringify(transportMeta) === JSON.stringify(held) ? { kind: "none" } : { kind: "none", transportMeta };
}

/**
 * The switch a PUT/PATCH asks for, if it asks for one. `none` when the request names no
 * engine or profile that moves the session (the route then handles model/effort as before).
 */
export function patchSessionTarget(input: TargetPatchInput): TargetPatchResult {
  const { session, config, body } = input;
  if ((body.engine === undefined || body.engine === session.engine) && body.profile === undefined) return { kind: "none" };

  const resolved = resolveSwitchTarget(config, session, body, { caller: "operator" });
  if (!resolved.ok) return { kind: "refused", error: resolved.error };
  const { target, own } = resolved;
  if (staysInSlot(config, session, target, resolved.remoteAccountPin)) return stayingMeta(session, resolved);
  if (input.busy) return { kind: "refused", error: "Cannot switch engine or profile while a turn is running, waiting, or queued" };

  const lastSwitch = operatorSwitchRecord(session, config, own, target);
  const switched = switchSessionTarget(session.id, switchWrite(body, resolved, lastSwitch));
  if (!switched) return { kind: "refused", error: "session not found" };
  chargeAccountStart({ accountPick: resolved.accountPick ?? undefined });
  recordSwitchNotice(session.id, input.emit, config, lastSwitch);
  return { kind: "switched", session: getSession(session.id) ?? switched };
}
