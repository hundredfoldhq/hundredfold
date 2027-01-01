import { reachRefusalFor } from "../calendar/privacy/dispatch-refusal.js";
import { NOBODY, type Starter } from "../calendar/privacy/personal-employees.js";
import type { HeldGrant } from "../sessions/held/held-sessions.js";
import { recordRequester, type Requester } from "../calendar/privacy/requesters.js";
import { behindStart, joinNoteBehind, NOTE_UNRECORDED, type BehindBoth, type NoteBehind, type PeopleBoth } from "../calendar/privacy/session-people.js";
import { peopleBehindChat } from "../notes/human/chat-people.js";
import { logger } from "../shared/logger.js";
import { initDb } from "../shared/db.js";
import { detach } from "../sessions/detachments.js";
import type { Employee, HundredfoldConfig, Session } from "../shared/types.js";
import { createSession, getSession, insertMessage, updateSession, enqueueQueueItem } from "../sessions/registry.js";
import { incomingKindOf, recordMessageEvent } from "../sessions/message-events.js";
import { validateNewSessionSelection, type NewSessionSelectionResult } from "../sessions/session-patch.js";
import { chargeAccountStart, metaWithAccountPick } from "../sessions/account-pin.js";
import type { AccountPick } from "../shared/fallback-chain-wire.js";
import type { RemoteAccountPin } from "../sessions/remote-account-pin.js";
import { childFallbackMode } from "../sessions/session-fallback.js";
import { childFallbackTarget, fallbackTargetRefusal, parseFallbackTargetPatch, prospectiveSession } from "../sessions/fallback-target.js";
import type { StoredFallbackTarget } from "../shared/session-fallback-config.js";
import type { SessionFallbackMode } from "../shared/session-fallback-config.js";
import { parseFallbackModeParam } from "./session-fallback-api.js";
import { choosesAccount, resolvePrimaryEngine } from "../sessions/primary-profile.js";
import { reroutedSessionMeta, type SessionReroute } from "../sessions/engine-override-window.js";
import { fileIdsToMedia, rehomeAttachmentsToSession } from "./files.js";
import { resolveMessageAudiences, speechContextApplies } from "./speech-context.js";
import { isRawEngineCommand } from "../shared/skill-commands.js";
import { dispatchWebSessionRun, resolveAttachmentPaths } from "./web-session-dispatch.js";
import { firstTurnDispatch } from "../sessions/queue-dispatch.js";
import type { ApiContext } from "./api.js";
import { awaitingFirstMessageMeta } from "../sessions/awaiting-first-message.js";
import { QUICK_PRESET_META_KEY } from "../sessions/quick-preset.js";
import { quickSpawnInput } from "./quick-spawn.js";
import { startTitleGeneration } from "../sessions/title-generation.js";
import { boardsOfSession } from "../calendar/privacy/marks.js";
import { employeeStanding } from "../calendar/privacy/personal-employees.js";
import { markedNotes } from "../calendar/privacy/marks.js";
import { isHeldSession } from "../sessions/held/held-sessions.js";

/**
 * Spawning a session, with nothing about HTTP in it.
 *
 * `POST /api/sessions` was the only way to start one, so a second caller — the
 * apps' `sessions.spawn` — would have had to reimplement employee
 * resolution, engine/model validation, the first message, the queue item and
 * the dispatch, and would have got one of them subtly wrong. The route keeps
 * what only a request can decide (who is asking, whose child this is, which
 * uploads came with it) and hands the rest here.
 */

/** Where a spawn came from, as the row records it. The default is the dashboard;
 *  an app passes its own so a session it started is attributable afterwards. */
export interface SpawnProvenance {
  source: string;
  sourceRef: string;
  /** The session's lane, where many sessions share a `sourceRef`; absent, the `sourceRef` itself. */
  sessionKey?: string;
}

/** A spawn that carries its first message. */
type FirstMessageInput = SpawnSessionInput & { prompt: string };

export type SpawnSessionInput = {
  /** The first message. Absent only with `awaitFirstMessage`. */
  prompt?: string;
  /** Already coerced against the portal name by the caller, because whether a
   *  name is a pseudo-employee depends on config the caller has read. */
  employee?: string | null;
  /** An engine name, or `claude:<name>` to start on a declared Claude account (sessions/primary-profile.ts). */
  engine?: unknown;
  model?: unknown;
  effortLevel?: unknown;
  /** The caller is a department-scoped session, which may not pick a Claude profile. */
  scopedCaller?: boolean;
  /** The caller is the operator, the only one who may pick a Claude profile for a member of a scoped department. */
  operatorCaller?: boolean;
  /**
   * A session made this start with the gateway's token and named itself (named-session.ts). It keeps the operator's
   * authority, but the chat it starts is agent-started: nobody typed its first message.
   */
  agentStarted?: boolean;
  /** Usage-limit mode for the new session (shared/session-fallback-config.ts); default: inherited from the parent. */
  fallbackMode?: unknown;
  /** The engine and model this session falls back to at a usage limit (`{ engine, model }`); default: the parent's when it passes its fallback on, else the config's chain. */
  fallbackTarget?: unknown;
  parentSessionId?: string;
  /**
   * Who is behind the start, which only a person's own employee asks about: it is reached only by its person and their other
   * personal employees (call C83). A spawn that says nothing reaches none; a calendar run says it is one (call C86).
   */
  starter?: Starter;
  /** Who the session acts for (calendar/privacy/requesters.ts). Absent for hooks and apps: it acts for nobody. */
  requester?: Requester;
  promptExcerpt?: string;
  /** The session's title; absent, it is made from the first message. */
  title?: string;
  userId?: string;
  /** Uploaded file ids, as the web route receives them. */
  attachments?: unknown;
  /** Paste the prompt into the engine's PTY view when it has one. */
  interactive?: boolean;
  /** The prompt came from speech, so the engine hears a hidden context note the
   *  persisted and queued text never carries. */
  speech?: boolean;
  provenance?: SpawnProvenance;
  /** The quick preset (research R11): see quick-spawn.ts. An engine that cannot drop its tools runs a plain session. */
  quick?: boolean;
  /**
   * Create the row idle: no first message, no turn, no engine run. The first
   * message arrives later through the ordinary delivery path (a spoken start),
   * and the row is marked so a voice conversation that ends without one can
   * discard it. Only the operator's `speech: true` spawn asks for this.
   */
  awaitFirstMessage?: boolean;
  /**
   * Detach `parentSessionId` from the new session in the transaction that writes
   * its row, so not even its first turn can wake the parent. Set only for
   * `notifyParent: false`, and only with a parent.
   */
  detachedFromParent?: boolean;
  /** Called in the transaction that writes the row, before the first message is stored or anything is told of the session. */
  onCreated?(sessionId: string): void;
  /** The session is held (sessions/held), written in the write that makes it. A session of a member's employee is held whether or not this is said. */
  held?: HeldGrant;
} &
  /**
   * Everybody behind the start (call C85), kept with the row as it is made, with everybody behind its parent. A spawn that says
   * nothing leaves no row, which reaches no personal employee and is reached by none.
   */
  BehindBoth;

/**
 * A refusal, or the session that now exists.
 *
 * `dispatched: false` is not a failure: the session was created and persisted
 * with its error on it, which is what the route has always answered 201 with.
 * Collapsing that into an error would change what an existing caller sees.
 */
export type SpawnSessionOutcome =
  | { ok: false; error: string; /** The HTTP status the refusal maps to; absent: 400. */ status?: 400 | 403 }
  | { ok: true; session: Session; dispatched: boolean };

function defaultProvenance(): SpawnProvenance {
  const sessionKey = `web:${Date.now()}`;
  return { source: "web", sourceRef: sessionKey };
}

/** The engine, model and effort a spawn resolves to, or why it cannot. An
 *  employee that no longer resolves fails closed rather than quietly becoming a
 *  gateway-default session. */
type SpawnSelection =
  | { ok: false; error: string; status?: 400 | 403 }
  | { ok: true; engineName: string; model?: string; effortLevel?: string; reroute?: SessionReroute; fallbackMode?: SessionFallbackMode; claudeConfigDir?: string; accountPick?: AccountPick; remoteAccountPin?: RemoteAccountPin; ownLogin?: true; quickPreset?: true };

/** The mode a spawn stores: its explicit one, else the parent's rule (undefined for a root). */
function resolveFallbackMode(
  config: HundredfoldConfig,
  input: SpawnSessionInput,
): { ok: true; mode: SessionFallbackMode | undefined } | { ok: false; error: string } {
  const param = parseFallbackModeParam(input.fallbackMode);
  if (!param.ok) return param;
  const parent = input.parentSessionId ? getSession(input.parentSessionId) : undefined;
  return { ok: true, mode: childFallbackMode(config, parent, param.mode) };
}

/**
 * The target a spawn names for itself, or why it cannot have it. It is checked against the session it will be
 * (its employee's scope and host) with the same filters PUT applies, so a refusal reads the same either way.
 */
function resolveFallbackTarget(
  config: HundredfoldConfig, input: SpawnSessionInput, employee: string | null, engineName: string, model: string | undefined,
): { ok: true; target: StoredFallbackTarget | undefined } | { ok: false; error: string } {
  const parsed = parseFallbackTargetPatch(input.fallbackTarget);
  if (!parsed.ok) return parsed;
  if (!parsed.target) return { ok: true, target: undefined };
  const prospective = prospectiveSession(config, { engine: engineName, model, employee });
  const refusal = fallbackTargetRefusal(config, prospective.session, prospective.employee, parsed.target);
  return refusal ? { ok: false, error: `fallbackTarget refused: ${refusal}` } : { ok: true, target: parsed.target };
}

/** What a spawn stores for fallback: its mode, and its target: the one it named, else the parent's when the parent passes its fallback on. */
function storedFallback(
  config: HundredfoldConfig, input: SpawnSessionInput, employee: string | null, selection: { engineName: string; model?: string; fallbackMode?: SessionFallbackMode },
): { ok: true; stored: { fallbackMode: SessionFallbackMode | undefined; fallbackTarget: StoredFallbackTarget | undefined } } | { ok: false; error: string } {
  const own = resolveFallbackTarget(config, input, employee, selection.engineName, selection.model);
  if (!own.ok) return own;
  const parent = input.parentSessionId ? getSession(input.parentSessionId) : undefined;
  const mode = selection.fallbackMode;
  return { ok: true, stored: { fallbackMode: mode, fallbackTarget: own.target ?? childFallbackTarget(config, parent, mode, { employee }) } };
}

/**
 * The engine a spawn names, and the Claude profile directory when it named one: `claude:<name>` is the engine "claude" on that declared account,
 * and everything after this sees the bare engine. `claude:@own` is the engine "claude" on its employee's own login, which names no directory but
 * is a chosen account all the same (`unbalanced`): nothing is balanced.
 */
function engineChoice(
  config: HundredfoldConfig, input: SpawnSessionInput, employee: Employee | undefined,
): { ok: true; engine: unknown; claudeConfigDir?: string; unbalanced?: true; ownLogin?: true } | { ok: false; error: string; status?: 400 | 403 } {
  if (typeof input.engine !== "string" || !input.engine.trim()) return { ok: true, engine: input.engine };
  const primary = resolvePrimaryEngine(config, input.engine, { employee, scopedCaller: input.scopedCaller, operatorCaller: input.operatorCaller });
  return primary.ok ? { ok: true, engine: primary.engine, claudeConfigDir: primary.profile?.profile.dir, ...(choosesAccount(primary) ? { unbalanced: true as const } : {}), ...(primary.ownLogin ? { ownLogin: true as const } : {}) } : primary;
}

/** The employee a spawn is for and the defaults it brings, or why there is none. */
async function resolveSpawnEmployee(
  config: HundredfoldConfig, employeeName: string | null, by: Starter = NOBODY,
): Promise<{ ok: false; error: string; status?: 403 } | { ok: true; employee?: Employee; defaults?: { engine: string; model?: string; effortLevel?: string; employee?: string } }> {
  if (!employeeName) return { ok: true };
  const { orgRegistry } = await import("./org-registry.js");
  const emp = orgRegistry(config).get(employeeName);
  // A transient org-registry/file-watcher miss must not silently turn an
  // employee spawn into a gateway-default session. Resolve the employee
  // first or fail closed, matching the delegation route.
  if (!emp) return { ok: false, error: `unknown agent "${employeeName}" — GET /api/org lists valid agents` };
  // A person's own employee is started only by that person and their other personal employees (call C83).
  const unreached = reachRefusalFor(initDb(), employeeName, by);
  if (unreached) return { ok: false, error: unreached.message, status: 403 };
  // GRS-017f: carry the employee slug so an unregistered configured
  // model produces the same actionable, employee-named error the
  // delegation route surfaces (not a cryptic bare-engine string).
  const defaults = { engine: emp.engine, ...(emp.model ? { model: emp.model } : {}), employee: employeeName, ...(emp.effortLevel ? { effortLevel: emp.effortLevel } : {}) };
  return { ok: true, employee: emp, defaults };
}

/** Synchronous on purpose: the account pick it makes is charged by the caller after the session row exists, with nothing awaited in between. */
function resolveSelection(
  config: HundredfoldConfig,
  input: SpawnSessionInput,
  who: Extract<Awaited<ReturnType<typeof resolveSpawnEmployee>>, { ok: true }>,
  fallbackMode: SessionFallbackMode | undefined,
): SpawnSelection {
  const employeeRecord = who.employee;
  const employeeDefaults = who.defaults;
  const choice = engineChoice(config, input, employeeRecord);
  if (!choice.ok) return choice;
  const selection = validateNewSessionSelection(config, {
    engine: choice.engine,
    model: input.model,
    effortLevel: input.effortLevel,
  }, { ...employeeDefaults, ...(fallbackMode ? { fallbackMode } : {}), ...(choice.unbalanced ? { namedProfile: true } : {}) });
  if (!selection.ok) return { ok: false, error: selection.error || "invalid engine/model/effort" };
  return spawnSelectionOf(config, selection, { fallbackMode, claudeConfigDir: choice.claudeConfigDir, ownLogin: choice.ownLogin });
}

/** The spawn a validated selection makes: the profile the caller named, else the account the balancer pinned. */
function spawnSelectionOf(
  config: HundredfoldConfig, selection: NewSessionSelectionResult, named: { fallbackMode: SessionFallbackMode | undefined; claudeConfigDir: string | undefined; ownLogin?: true },
): SpawnSelection {
  const claudeConfigDir = named.claudeConfigDir ?? selection.claudeConfigDir ?? undefined;
  return {
    ok: true,
    engineName: selection.engine || config.engines.default,
    model: selection.model,
    effortLevel: selection.effortLevel,
    reroute: selection.reroute,
    ...(named.fallbackMode ? { fallbackMode: named.fallbackMode } : {}),
    ...(claudeConfigDir ? { claudeConfigDir } : {}),
    ...(selection.accountPick ? { accountPick: selection.accountPick } : {}),
    ...(selection.remoteAccountPin ? { remoteAccountPin: selection.remoteAccountPin } : {}),
    // The caller named `claude:@own`: recorded so the chip can tell it from a session that merely has no pick.
    ...(named.ownLogin ? { ownLogin: true as const } : {}),
  };
}

/**
 * Mark the session running, queue its first turn and dispatch it.
 *
 * Split from the creation above because the two fail differently: nothing here
 * can refuse the spawn, and everything here has a persisted row to attach its
 * outcome to.
 */
function startFirstTurn(
  context: ApiContext,
  session: Session,
  input: FirstMessageInput,
  engineName: string,
): SpawnSessionOutcome {
  // Run engine asynchronously — respond immediately, push result via WebSocket.
  // CLI-mode session creation uses the engine's PTY view when one exists
  // (Claude, Antigravity). Engines without a PTY view fall back to normal chat.
  const ptyEngine = input.interactive ? context.ptyViewEngines?.[engineName] : undefined;
  const engine = ptyEngine ?? context.sessionManager.getEngine(engineName);
  if (!engine) {
    const lastError = `Engine "${engineName}" not available`;
    updateSession(session.id, { status: "error", lastError });
    return { ok: true, session: { ...session, status: "error", lastError }, dispatched: false };
  }

  // Set status to "running" synchronously BEFORE returning. This prevents a
  // race condition where the caller polls immediately and sees "idle" status
  // before the turn has a chance to set "running".
  updateSession(session.id, { status: "running", lastActivity: new Date().toISOString() });
  session.status = "running";

  const attachmentPaths = resolveAttachmentPaths(input.attachments);
  const queueSessionKey = session.sessionKey || session.sourceRef || session.id;
  // Speech-derived first messages carry a hidden context note to the engine
  // only; the persisted and queued prompt stays the operator's exact text.
  // Interactive dispatch pastes the prompt into the visible PTY, so the note is
  // suppressed there (ptyEngine truthy) and only rides headless dispatch.
  const speechDerived = speechContextApplies({
    speech: input.speech === true,
    isNotification: false,
    promptRendered: !!ptyEngine,
    rawEngineCommand: isRawEngineCommand(session.engine, input.prompt),
  });
  const { engine: enginePrompt } = resolveMessageAudiences(input.prompt, speechDerived);

  // The row records what the turn runs on, so a replay after a restart still has it.
  const dispatch = firstTurnDispatch(attachmentPaths, { speechDerived, typed: input.operatorCaller === true });
  const queueItemId = enqueueQueueItem(session.id, queueSessionKey, input.prompt, { dispatch });
  context.emit("queue:updated", { sessionId: session.id, sessionKey: queueSessionKey });

  dispatchWebSessionRun(session, enginePrompt, engine, context, {
    queueItemId,
    attachments: attachmentPaths.length > 0 ? attachmentPaths : undefined,
    operatorTurn: input.operatorCaller === true,
  });
  nameFromFirstMessage(context, session, input);
  return { ok: true, session, dispatched: true };
}

/** A held chat, a person's own employee's, or one that carries a private board's mark or a note's. */
function wordsStayPrivate(session: Session): boolean {
  const db = initDb();
  if (isHeldSession(session.id) || employeeStanding(db, session.employee).kind === "personal") return true;
  return boardsOfSession(db, session.id).length > 0 || markedNotes(db, [session.id]).length > 0;
}

/**
 * A chat the operator starts by hand is named from its first message by a short model call (sessions/title-generation.ts),
 * started beside the turn and never awaited. Left out: a chat that was given a title, a child or agent-started session
 * (nobody reads its name in a list the way they read their own chats), and a chat whose words stay private (held, a
 * person's own employee, carrying a private mark from the start, or marked by a note as it is made), which never leave
 * for a third party.
 */
function nameFromFirstMessage(context: ApiContext, session: Session, input: FirstMessageInput): void {
  if (input.operatorCaller !== true || input.agentStarted || input.title || input.parentSessionId || input.provenance) return;
  if (isRawEngineCommand(session.engine, input.prompt)) return;
  if (wordsStayPrivate(session)) return;
  void startTitleGeneration({ session, firstMessage: input.prompt, getConfig: context.getConfig, emit: context.emit });
}

/**
 * First-message attachments were uploaded before the session existed (FILES_DIR).
 * Re-home them under uploads/<date>/<sessionId>/ now that we have an id, then persist
 * the media on the user message so the bubble renders chips/thumbnails on reload.
 */
function recordFirstMessage(session: Session, input: FirstMessageInput): void {
  rehomeAttachmentsToSession(input.attachments, session.id);
  const newSessionMedia = fileIdsToMedia(input.attachments);
  insertMessage(session.id, "user", input.prompt, newSessionMedia.length > 0 ? newSessionMedia : undefined);
  // The operator's own start, a hook or a calendar run (it has a provenance and no caller), or a session's brief.
  recordMessageEvent(session.id, incomingKindOf("user", undefined, input.operatorCaller ? "operator" : input.provenance ? "system" : "agent"));
}

export async function spawnSession(
  context: ApiContext,
  requested: SpawnSessionInput,
): Promise<SpawnSessionOutcome> {
  if (!requested.awaitFirstMessage && typeof requested.prompt !== "string") return { ok: false, error: "prompt or message is required" };
  const config = context.getConfig();
  const input = quickSpawnInput(config, requested);
  const employeeName = input.employee ?? null;
  const fallbackMode = resolveFallbackMode(config, input);
  if (!fallbackMode.ok) return fallbackMode;
  const who = await resolveSpawnEmployee(config, employeeName, input.starter);
  if (!who.ok) return who;
  // Everything that awaits is done: from the pick to the charge below runs in one synchronous stretch.
  const selection = resolveSelection(config, input, who, fallbackMode.mode);
  if (!selection.ok) return selection;
  const fallback = storedFallback(config, input, employeeName, selection);
  if (!fallback.ok) return fallback;

  const session = createSpawnedSession(config, input, employeeName, markQuick(context, input, selection), fallback.stored);
  logger.info(`Web session created: ${session.id} (model=${selection.model || "default"})`);
  if (input.awaitFirstMessage) return { ok: true, session, dispatched: false };
  const first: FirstMessageInput = { ...input, prompt: input.prompt as string };
  recordFirstMessage(session, first);

  return startFirstTurn(context, session, first, selection.engineName);
}

/** A quick spawn on an engine that can run one is marked so; on any other it is a plain session. */
function markQuick(context: ApiContext, input: SpawnSessionInput, selection: Extract<SpawnSelection, { ok: true }>): Extract<SpawnSelection, { ok: true }> {
  const supported = input.quick && context.sessionManager.getEngine(selection.engineName)?.supportsQuick;
  return supported ? { ...selection, quickPreset: true } : selection;
}

/** Everybody behind a spawn, both ways, as `createSession` takes them. */
function spawnPeople({ behind, noteBehind, parentSessionId }: SpawnSessionInput): PeopleBoth {
  const listed = noteBehindStart(noteBehind, parentSessionId);
  return behind ? { people: behindStart(initDb(), behind, parentSessionId), noteBehind: listed } : { noteBehind: listed };
}

/** `behindStart` for notes: whoever starts it, and everybody behind its parent. A start that says nothing is not recorded. */
function noteBehindStart(started: SpawnSessionInput["noteBehind"], parentSessionId: string | undefined): NoteBehind {
  return joinNoteBehind(started ?? NOTE_UNRECORDED, parentSessionId ? peopleBehindChat(initDb(), parentSessionId) : undefined);
}

/** The row for a spawn, charged to the account the balancer picked once it exists. */
function createSpawnedSession(
  config: HundredfoldConfig, input: SpawnSessionInput, employeeName: string | null,
  selection: Extract<SpawnSelection, { ok: true }>, stored: { fallbackMode: SessionFallbackMode | undefined; fallbackTarget: StoredFallbackTarget | undefined },
): Session {
  const provenance = input.provenance ?? defaultProvenance();
  const create = () => createSession({
    engine: selection.engineName,
    source: provenance.source,
    sourceRef: provenance.sourceRef,
    // The transport a reply surfaces on, which is the dashboard however the
    // spawn was asked for — an app has no channel of its own to answer to.
    connector: "web",
    sessionKey: provenance.sessionKey ?? provenance.sourceRef,
    replyContext: { source: "web" },
    userId: input.userId,
    ...(input.held ? { held: input.held } : {}),
    // A session tagged with the portal name is a direct/COO session, not a
    // pseudo-employee (there is no org employee by the portal's name).
    // Coerce it to null so it buckets into the direct group rather than
    // spawning a phantom group that renders with the portal's own title.
    employee: employeeName,
    parentSessionId: input.parentSessionId,
    ...spawnPeople(input),
    effortLevel: selection.effortLevel,
    ...stored,
    claudeConfigDir: selection.claudeConfigDir,
    // Honor the requested model so API clients can pin per-employee models
    // (e.g. MCP servers that look up org/<employee>.yaml and pass the
    // employee's configured model). Without this, the turn falls back to
    // config.engines.claude.model, breaking per-employee routing. Fixes #38.
    model: selection.model,
    prompt: input.prompt,
    // Optional excerpt override (callers that wrap the operator's ask in a
    // scaffolded prompt pass the verbatim ask so list UIs show that instead).
    promptExcerpt: input.promptExcerpt,
    title: input.title,
    portalName: config.portal?.portalName,
    transportMeta: reroutedSessionMeta(selection.reroute, awaitingFirstMessageMeta(input, metaWithAccountPick(selection.quickPreset ? { [QUICK_PRESET_META_KEY]: true } : undefined, selection))),
  });
  // The detachment, the requester and what the caller ties to the session land with the row, before the first turn can be enqueued.
  const session = initDb().transaction(() => {
    const created = create();
    if (input.detachedFromParent && input.parentSessionId) detach(input.parentSessionId, created.id, "creation");
    recordRequester(initDb(), created.id, input.requester);
    input.onCreated?.(created.id);
    return created;
  })();
  chargeAccountStart(selection);
  return session;
}
