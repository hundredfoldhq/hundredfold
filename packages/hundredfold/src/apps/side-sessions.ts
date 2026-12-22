import { UNKNOWN_BEHIND } from "../calendar/privacy/session-people.js";
import { isSessionAwaitingOwnWork } from "../sessions/held-replies.js";
import { isQuickSession } from "../sessions/quick-preset.js";
import { archiveSession, getSession, listSessions, updateSession } from "../sessions/registry.js";
import { initDb } from "../shared/db.js";
import type { GatewayEmit } from "../shared/gateway-events.js";
import type { JsonObject, Session } from "../shared/types.js";
import { messageSession, type MessageResult } from "./app-message.js";
import { requireHostGateway } from "./host/gateway-link.js";
import { cappedValue, cutToCap } from "./limits.js";
import { provenanceRef } from "./host/owner.js";
import { assertVerbAllowed } from "./host/permissions.js";
import type { Origin } from "./protocol.js";
import type { SettledTurn, SideSessionHandler } from "./side-session-hook.js";
import { insertCallback } from "./timer-store.js";
import type { AppTimers } from "./timers.js";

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
  /** Delivers the results that are kept for callbacks. */
  timers: Pick<AppTimers, "clock" | "pump">;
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
  const prompt = cappedValue("sessions.start", "prompt", optionalText(request, "prompt"));
  if (!prompt) throw new TypeError("sessions.start needs a `prompt`");
  const preset = request.preset ?? "agent";
  if (preset !== "quick" && preset !== "agent") throw new TypeError('sessions.start: `preset` is "quick" or "agent"');
  return {
    prompt,
    preset,
    employee: optionalText(request, "employee"),
    model: optionalText(request, "model"),
    callback: optionalText(request, "callback"),
    payload: cappedValue("sessions.start", "payload", request.payload),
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

function resultOf(session: Session, turn: SettledTurn): SideSessionResult {
  return {
    sessionId: session.id,
    ok: !turn.error,
    ...(turn.error ? { error: cutToCap(turn.error) } : { answer: cutToCap(turn.result ?? "") }),
    payload: session.transportMeta?.appPayload,
  };
}

/** Mark the session's result taken and keep it for the callback, as one write, so that a stop cannot lose it. */
function keepResult(row: Session, turn: SettledTurn, now: number): boolean {
  const fn = row.transportMeta?.appCallback;
  const origin = row.transportMeta?.origin as Origin | undefined;
  initDb().transaction(() => {
    updateMeta(row.id, { appSettled: true });
    if (typeof fn === "string") insertCallback(row.sourceRef, { fn, sessionId: row.id, result: resultOf(row, turn), origin }, now);
  })();
  return typeof fn === "string";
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
    if (request.preset === "quick") this.noteQuick(appId, isQuickSession(session) ? null : session.engine);
    return { sessionId: session.id };
  }

  settled(session: Session, turn: SettledTurn): void {
    const row = awaitedResult(session.id, turn);
    if (!row) return;
    if (keepResult(row, turn, this.options.timers.clock.now())) this.options.timers.pump();
    else this.delivered(row.id);
  }

  /** The app's data is going: a session still running for it has nobody to report to, and keeps none of its payload. */
  forget(appId: string): void {
    for (const { id, sourceRef, transportMeta } of listSessions({ source: "app", includeArchived: true })) {
      if (sourceRef !== appId || !transportMeta?.[APP_PRESET] || transportMeta.appSettled) continue;
      updateMeta(id, { appCallback: null, appPayload: null });
    }
  }

  /** Nothing more is to come of a side session's result: a quick one is put away. */
  delivered(sessionId: string): void {
    const quick = getSession(sessionId)?.transportMeta?.[APP_PRESET] === "quick";
    if (quick && archiveSession(sessionId)) this.options.emit("session:updated", { sessionId });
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

  ranPlain(session: Session, engine: string): void {
    this.noteQuick(session.sourceRef, engine);
  }

  /** `plainOn` names the engine a quick session ran as a plain one on, or is null when it ran quick. */
  private noteQuick(appId: string, plainOn: string | null): void {
    if ((this.plainQuick.get(appId) ?? null) === plainOn) return;
    if (plainOn === null) this.plainQuick.delete(appId);
    else this.plainQuick.set(appId, plainOn);
    this.options.onWarning(appId);
  }
}
