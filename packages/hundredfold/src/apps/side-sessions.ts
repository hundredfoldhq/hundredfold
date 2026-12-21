import { UNKNOWN_BEHIND } from "../calendar/privacy/session-people.js";
import { isSessionAwaitingOwnWork } from "../sessions/held-replies.js";
import { isQuickSession } from "../sessions/quick-preset.js";
import { archiveSession, getSession, updateSession } from "../sessions/registry.js";
import type { GatewayEmit } from "../shared/gateway-events.js";
import { logger } from "../shared/logger.js";
import type { JsonObject, Session } from "../shared/types.js";
import { messageSession, type MessageResult } from "./app-message.js";
import { requireHostGateway } from "./host/gateway-link.js";
import { provenanceRef } from "./host/owner.js";
import { assertVerbAllowed } from "./host/permissions.js";
import type { Origin } from "./protocol.js";
import type { SettledTurn, SideSessionHandler } from "./side-session-hook.js";
import type { AppRunner } from "./timers.js";

/**
 * Side sessions (contract §6, research R11): a normal session an app starts, whose row carries the callback that receives
 * its result.
 */

export interface SideSessionResult {
  sessionId: string;
  ok: boolean;
  answer?: string;
  error?: string;
  payload: unknown;
}

export interface SessionRequests {
  message(appId: string, sessionId: unknown, text: unknown): Promise<MessageResult>;
  start(appId: string, request: unknown, origin: Origin | undefined): Promise<{ sessionId: string }>;
}

export interface SideSessionsOptions {
  emit: GatewayEmit;
  /** Null while the app cannot run. */
  ready: (appId: string) => Promise<AppRunner | null>;
  /** Every function the app declares, or null when there is no build to check against. */
  functions: (appId: string) => ReadonlySet<string> | null;
  /** What the app calls itself. */
  nameOf: (appId: string) => string;
  onWarning: (appId: string) => void;
}

interface StartRequest {
  prompt: string;
  preset: "quick" | "agent";
  employee?: string;
  model?: string;
  callback?: string;
  payload?: unknown;
}

function optionalText(request: Record<string, unknown>, name: string): string | undefined {
  const value = request[name];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.trim()) throw new TypeError(`sessions.start: \`${name}\` must be some text`);
  return value;
}

function startRequest(raw: unknown): StartRequest {
  const request = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const prompt = optionalText(request, "prompt");
  if (!prompt) throw new TypeError("sessions.start needs a `prompt`");
  const preset = request.preset ?? "agent";
  if (preset !== "quick" && preset !== "agent") throw new TypeError('sessions.start: `preset` is "quick" or "agent"');
  return {
    prompt,
    preset,
    employee: optionalText(request, "employee"),
    model: optionalText(request, "model"),
    callback: optionalText(request, "callback"),
    payload: request.payload,
  };
}

const APP_PRESET = "appPreset";

function updateMeta(sessionId: string, patch: JsonObject): void {
  updateSession(sessionId, { transportMeta: { ...getSession(sessionId)?.transportMeta, ...patch } });
}

/** The side session whose result this turn is, or null: any other session, one already handed over, or a reply written
 *  while its own background work runs, where the turn that work wakes has the result. */
function awaitedResult(sessionId: string, turn: SettledTurn): Session | null {
  const row = getSession(sessionId);
  if (!row?.transportMeta?.[APP_PRESET] || row.transportMeta.appSettled) return null;
  return turn.error || !isSessionAwaitingOwnWork(row.id) ? row : null;
}

export class SideSessions implements SessionRequests, SideSessionHandler {
  /** Apps whose last quick start ran a plain session, with the engine that could not do otherwise. */
  private readonly plainQuick = new Map<string, string>();

  constructor(private readonly options: SideSessionsOptions) {}

  warnings(appId: string): string[] {
    const engine = this.plainQuick.get(appId);
    return engine ? [`quick preset not supported on ${engine}; ran a plain session`] : [];
  }

  message(appId: string, sessionId: unknown, text: unknown): Promise<MessageResult> {
    return messageSession({ id: appId, name: this.options.nameOf(appId) }, sessionId, text);
  }

  async start(appId: string, raw: unknown, origin: Origin | undefined): Promise<{ sessionId: string }> {
    const request = startRequest(raw);
    if (request.callback && this.options.functions(appId)?.has(request.callback) === false) {
      throw new Error(`there is no server function "${request.callback}"`);
    }
    const session = await this.spawn(appId, request, origin);
    if (request.preset === "quick") this.noteQuick(appId, session);
    return { sessionId: session.id };
  }

  async settled(session: Session, turn: SettledTurn): Promise<void> {
    const row = awaitedResult(session.id, turn);
    if (!row) return;
    updateMeta(row.id, { appSettled: true });
    const callback = row.transportMeta?.appCallback;
    try {
      if (typeof callback === "string") await this.callBack(row, callback, turn);
    } catch (err) {
      logger.warn(`App "${row.sourceRef}" callback "${String(callback)}" failed for session ${row.id}: ${err instanceof Error ? err.message : err}`);
    }
    if (row.transportMeta?.[APP_PRESET] === "quick" && archiveSession(row.id)) this.options.emit("session:updated", { sessionId: row.id });
  }

  private async spawn(appId: string, request: StartRequest, origin: Origin | undefined): Promise<Session> {
    assertVerbAllowed(appId, "sessions.spawn", "app");
    const quick = request.preset === "quick";
    const meta: JsonObject = {
      [APP_PRESET]: request.preset,
      ...(request.callback ? { appCallback: request.callback } : {}),
      ...(request.payload === undefined ? {} : { appPayload: request.payload as JsonObject }),
      ...(origin ? { origin: { ...origin } } : {}),
    };
    const outcome = await requireHostGateway("app", "sessions.spawn").spawnSession({
      prompt: request.prompt,
      employee: quick ? null : (request.employee ?? null),
      model: quick ? undefined : request.model,
      quick,
      provenance: { source: "app", sourceRef: appId, sessionKey: provenanceRef({ kind: "app", id: appId }) },
      behind: UNKNOWN_BEHIND,
      onCreated: (sessionId) => updateMeta(sessionId, meta),
    });
    if (!outcome.ok) throw new Error(`sessions.start refused: ${outcome.error}`);
    if (!outcome.dispatched) throw new Error(`sessions.start: ${outcome.session.lastError ?? "the session did not start"}`);
    return outcome.session;
  }

  private noteQuick(appId: string, session: Session): void {
    const plain = !isQuickSession(session);
    if (plain === this.plainQuick.has(appId) && (!plain || this.plainQuick.get(appId) === session.engine)) return;
    if (plain) this.plainQuick.set(appId, session.engine);
    else this.plainQuick.delete(appId);
    this.options.onWarning(appId);
  }

  private async callBack(session: Session, callback: string, turn: SettledTurn): Promise<void> {
    const appId = session.sourceRef;
    const result: SideSessionResult = {
      sessionId: session.id,
      ok: !turn.error,
      ...(turn.error ? { error: turn.error } : { answer: turn.result ?? "" }),
      payload: session.transportMeta?.appPayload,
    };
    const runner = await this.options.ready(appId);
    if (!runner) {
      logger.warn(`App "${appId}" cannot run, so "${callback}" was not called for side session ${session.id} (${result.ok ? "it succeeded" : result.error})`);
      return;
    }
    const origin = session.transportMeta?.origin as Origin | undefined;
    await runner.call(callback, result, { kind: "session-callback", sessionId: session.id, ...(origin ? { origin } : {}) }, () => {});
  }
}
