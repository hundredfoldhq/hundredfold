import { recordRequester, type Requester } from "../calendar/privacy/requesters.js";
import { recordWriters } from "../calendar/privacy/people-writes.js";
import type { Behind } from "../calendar/privacy/session-people.js";
import { SESSION_RESET_INTERRUPTION_REASON } from "./interruption-reasons.js";
import { initDb } from "../shared/db.js";
import { refusePersonalEmployeeSession, refuseScopedConnectorSession } from "./scoped-connector.js";
import type {
  Connector,
  Employee,
  Engine,
  IncomingMessage,
  HundredfoldConfig,
  Session,
  Target,
} from "../shared/types.js";
import { isInterruptibleEngine } from "../shared/types.js";
import { newSessionEngineSelection } from "./new-session-engine.js";
import { chargeAccountStart } from "./account-pin.js";
import { removeCodexSessionHome } from "../engines/codex.js";
import { endSessionAllowance } from "../work-grants/end-session.js";
import { ptySnapshotStore } from "../engines/pty-snapshot.js";
import {
  createSession,
  deleteSession,
  getSession,
  getSessionBySessionKey,
  insertMessage,
  updateSession,
  beginSessionAttempt,
} from "./registry.js";
import { SessionQueue } from "./queue.js";
import { closeQueueRows } from "./queue-stop.js";
import { storedPausedLanes } from "./queue-pause-store.js";
import { droppedSendsOf } from "../gateway/stopped-sends.js";
import { enqueueRowlessTurn } from "./compaction-in-flight.js";
import { logger } from "../shared/logger.js";
import { AUTO_COMPACT_BUDGET_HOLD_KEY } from "../shared/auto-compact-config.js";
import { loadJobs } from "../cron/jobs.js";
import { setCronJobEnabled, triggerCronJob } from "../cron/scheduler.js";
import { reconcileWorkItem } from "../work-items/reconcile.js";
import { hasTodoDetachmentRow } from "../work-items/todo-detachments.js";
// Re-exported because the gateway API reverts an expired override on session reads.
import { maybeRevertEngineOverride } from "./engine-override.js";
export { maybeRevertEngineOverride };
import { runTurn } from "./turn/runner.js";
import { markCronFireAttempt } from "./cron-fire.js";
import { removeSpentDownloads } from "./turn/superseded.js";
import { noteAttachments } from "./attachment-notes.js";
import { markSender, withQuote } from "./connector-sender.js";
import { resolveTurnHierarchy } from "./turn/preflight.js";
import { createConnectorTurnSurface } from "./turn/connector-surface.js";
import type { GatewayEmit } from "../shared/gateway-events.js";
import { incomingKindOf, recordMessageEvent } from "./message-events.js";

export interface RouteOptions {
  employee?: Employee;
  engine?: string;
  model?: string;
  effortLevel?: string;
  title?: string;
  /**
   * Called once the session row exists and before its turn is queued. `route()`
   * only resolves when the whole turn has finished, so a caller that needs the
   * session recorded elsewhere WHILE it works (a Todo link, a claim) must do it
   * here, not after `route()` returns. A throw is logged and does not stop the turn.
   */
  onSessionReady?: (session: Session) => void;
  /** Who the session acts for, recorded once; a session that already has a requester keeps it. */
  requester?: Requester;
  /**
   * Who is behind this message (call C85): added to the session it starts or goes into. Absent leaves no row on a new
   * session, which reaches no personal employee, and adds none to an existing one.
   */
  behind?: Behind;
}

export function mergeTransportMeta(
  existing: Session["transportMeta"],
  incoming: IncomingMessage["transportMeta"],
): Session["transportMeta"] {
  const baseExisting = (existing && typeof existing === "object" && !Array.isArray(existing))
    ? (existing as Record<string, unknown>)
    : {};
  const baseIncoming = (incoming && typeof incoming === "object" && !Array.isArray(incoming))
    ? (incoming as Record<string, unknown>)
    : {};

  const merged: Record<string, unknown> = { ...baseExisting, ...baseIncoming };

  // Keep Hundredfold's internal keys from transport adapters. Engine thread ids live in the
  // registry's typed engineSessions column, out of reach of any connector merge.
  for (const key of [
    "engineOverride", "fallbackRun", "fallbackHops", "fallbackServedBy",
    "claudeSyncSince",
    "claudeSyncAccount",
    "engineSyncTarget",
    "engineSyncSince",
    "engineSyncMode",
    "pendingSwitch",
    "lastSwitch",
    "transcriptSyncedThrough",
    "transcriptActivityAt",
    "delegationCompletionTracked",
    "delegationCompletionContract",
    AUTO_COMPACT_BUDGET_HOLD_KEY,
  ]) {
    if (baseExisting[key] !== undefined) merged[key] = baseExisting[key];
  }

  return merged as any;
}

export class SessionManager {
  private config: HundredfoldConfig;
  private engines: Map<string, Engine>;
  private gatewayBootId: string;
  private queue = new SessionQueue(storedPausedLanes());
  private connectorProvider: () => Map<string, Connector> = () => new Map();
  private gatewayEmit: GatewayEmit | undefined;

  constructor(
    config: HundredfoldConfig,
    engines: Map<string, Engine>,
    gatewayBootId = "",
  ) {
    this.config = config;
    this.engines = engines;
    this.gatewayBootId = gatewayBootId;
  }
  setConnectorProvider(provider: () => Map<string, Connector>): void {
    this.connectorProvider = provider;
  }

  setGatewayEmitter(next: GatewayEmit | undefined): void {
    this.gatewayEmit = next;
  }

  /** Live connector ids — reflects reloads, with no cached copy to refresh. */
  private connectorNames(): string[] { return [...this.connectorProvider().keys()]; }

  setConfig(config: HundredfoldConfig): void {
    this.config = config;
  }

  getEngine(name: string): Engine | undefined {
    return this.engines.get(name);
  }

  getEngines(): Map<string, Engine> {
    return this.engines;
  }

  getQueue(): SessionQueue {
    return this.queue;
  }

  async route(msg: IncomingMessage, connector: Connector, opts: RouteOptions = {}): Promise<{ sessionId: string } | void> {
    if (await this.handleCommand(msg, connector, opts.employee)) return;
    // After the commands, which match on exactly what the sender wrote.
    const written = msg.text;
    msg = noteAttachments(msg);
    if (refusePersonalEmployeeSession(msg, opts.employee?.name, connector)) return;

    let session = getSessionBySessionKey(msg.sessionKey);
    if (!session && refuseScopedConnectorSession(msg, opts.employee?.name, connector)) return;
    if (!session) {
      // Pick, create and charge run in one synchronous stretch: no concurrent start reads the credits between them.
      const { accountPick, ...selection } = newSessionEngineSelection(this.config, this.engines, opts, msg.transportMeta);
      session = createSession({
        ...selection,
        source: msg.source,
        sourceRef: msg.sessionKey,
        connector: msg.connector,
        sessionKey: msg.sessionKey,
        replyContext: msg.replyContext,
        messageId: msg.messageId,
        employee: opts.employee?.name ?? undefined,
        ...(opts.behind ? { people: opts.behind } : {}),
        title: opts.title,
        prompt: written, // what the sender wrote: the notes would make a poor title
        portalName: this.config.portal?.portalName,
      });
      chargeAccountStart({ accountPick });
      logger.info(
        `Created new session ${session.id} for ${msg.sessionKey}` +
        (opts.employee ? ` (employee: ${opts.employee.name})` : ""),
      );
    } else {
      const mergedMeta = mergeTransportMeta(session.transportMeta, msg.transportMeta);
      session = updateSession(session.id, {
        replyContext: msg.replyContext,
        messageId: msg.messageId ?? null,
        transportMeta: mergedMeta,
        ...(opts.model ? { model: opts.model } : {}),
        ...(opts.effortLevel ? { effortLevel: opts.effortLevel } : {}),
      }) ?? session;
      // Whoever wrote this message is behind the session; one that names nobody counts as somebody else. A new session's row already says so.
      recordWriters(initDb(), session.id, opts.behind);
    }

    msg = withQuote(msg, session.id);

    // Only a session this source opened: a connector message reaching a cron or board-walk session does not adopt it.
    if (session.source === msg.source) recordRequester(initDb(), session.id, opts.requester);
    session = maybeRevertEngineOverride(session, opts.employee, this.config);
    this.queue.clearCancelled(msg.sessionKey);

    const target = connector.reconstructTarget(msg.replyContext);
    target.messageTs ??= msg.messageId;
    markSender(target, session, opts.employee?.displayName);

    const attachmentPaths = msg.attachments
      .map((attachment) => attachment.localPath)
      .filter((filePath): filePath is string => !!filePath);

    if (session.status === "waiting") {
      // A new message on a rate-limit-paused session is an explicit "retry now". handleRateLimit's
      // wait loop sleeps until the reported resetsAt while holding this session's queue slot, so
      // queueing behind it would park the message on a stale reset. Leaving `waiting` unwinds that
      // loop as cancelled and frees the queue; the enqueue below then runs at once.
      session = updateSession(session.id, {
        status: "idle",
        lastActivity: new Date().toISOString(),
        lastError: null,
      }) ?? session;
    }

    if (session.status === "running" && this.queue.isRunning(msg.sessionKey) && connector.getCapabilities().reactions) {
      await connector.addReaction(target, "clock1").catch(() => {});
    }

    const sessionId = session.id;

    if (opts.onSessionReady) {
      try {
        opts.onSessionReady(session);
      } catch (hookErr) {
        logger.warn(`onSessionReady hook for session ${sessionId} failed: ${hookErr instanceof Error ? hookErr.message : hookErr}`);
      }
    }

    await enqueueRowlessTurn(
      sessionId,
      msg.text,
      (slot) => this.queue.enqueue(msg.sessionKey, slot),
      () => this.runSession(session!, msg, attachmentPaths, connector, target, opts.employee),
    );

    return { sessionId };
  }

  private async runSession(
    session: Session,
    msg: IncomingMessage,
    attachments: string[],
    connector: Connector,
    target: Target,
    employee?: Employee,
  ): Promise<void> {
    const liveSession = getSession(session.id);
    if (!liveSession) {
      logger.warn(`Skipping queued turn for deleted session ${session.id}`);
      return;
    }
    session = liveSession;

    insertMessage(session.id, "user", msg.text);
    recordMessageEvent(session.id, incomingKindOf("user", undefined, "system"));

    // Mark running before anything else can fail, so a preflight error settles
    // the attempt instead of leaving the session looking idle with a live token.
    const startedAttempt = beginSessionAttempt(session.id, {
      replyContext: msg.replyContext,
      messageId: msg.messageId ?? null,
      transportMeta: mergeTransportMeta(session.transportMeta, msg.transportMeta),
      lastActivity: new Date().toISOString(),
      // A turn here exists because a message arrived in the connector's own
      // conversation: the only way to start one on a connector chat. A send
      // from another session, a delegation brief or a sub-task's report is
      // delivered through the gateway's message route, which does not stamp.
      attemptOperatorTurn: true,
    });
    if (!startedAttempt?.attemptToken) return;
    // A job's fire: what a restart would owe the job's channel.
    const attempt = msg.source === "cron" ? markCronFireAttempt(startedAttempt) : startedAttempt;

    const surface = createConnectorTurnSurface({
      connector,
      target,
      session: startedAttempt,
      config: this.config,
      decorate: session.source !== "cron",
      emit: this.gatewayEmit,
    });

    try {
      await runTurn({
        session: attempt,
        attemptToken: startedAttempt.attemptToken,
        prompt: msg.text,
        typedText: msg.typedText,
        attachments,
        employee,
        config: this.config,
        engines: this.engines,
        gatewayBootId: this.gatewayBootId,
        connectorNames: this.connectorNames(),
        roster: await resolveTurnHierarchy(this.config),
        channel: msg.channel,
        thread: msg.thread,
        user: msg.user,
        channelName: (msg.transportMeta?.channelName as string) || undefined,
        // Re-read at settle time: a connector can move the reply target while
        // the turn runs, and the receipt must record where it actually landed.
        terminalFields: () => ({
          replyContext: msg.replyContext,
          messageId: msg.messageId ?? null,
          transportMeta: mergeTransportMeta(
            getSessionBySessionKey(msg.sessionKey)?.transportMeta ?? startedAttempt.transportMeta,
            msg.transportMeta,
          ),
        }),
        announceUsageWarnings: session.source !== "cron",
      }, surface);
    } finally {
      connector.turnEnded?.(target);
      // Clean up temp attachment files downloaded from the connector, less any an interrupt still holds.
      removeSpentDownloads(attachments);

      // NOTE: neither the interactive engine's per-session --settings file NOR its
      // --mcp-config file is cleaned up here. A warm PTY survives across turns and
      // keeps both paths on its command line for its entire life (a cold respawn on
      // model/effort change re-reads --mcp-config). Their lifetime is owned by
      // PtyLifecycleManager (onCleanup), not the per-turn runSession lifecycle.
    }
  }

  async handleCommand(msg: IncomingMessage, connector: Connector, employee?: Employee): Promise<boolean> {
    const text = msg.text.trim();
    const target = connector.reconstructTarget(msg.replyContext);
    target.messageTs ??= msg.messageId;
    const speaking = { employee: employee?.name, sourceRef: msg.sessionKey, source: msg.source };
    markSender(target, { ...speaking, id: getSessionBySessionKey(msg.sessionKey)?.id ?? null }, employee?.displayName);

    if (text === "/new" || text.startsWith("/new ")) {
      this.resetSession(msg.sessionKey);
      // Nothing of the chat that has just ended is in the answer, so a reply to it starts the next one unmarked.
      markSender(target, { ...speaking, id: null }, employee?.displayName);
      await connector.replyMessage(target, "Session reset. Starting fresh.");
      logger.info(`Session reset for ${msg.sessionKey}`);
      return true;
    }

    if (text === "/status" || text.startsWith("/status ")) {
      const session = getSessionBySessionKey(msg.sessionKey);
      if (!session) {
        await connector.replyMessage(target, "No active session for this conversation.");
        return true;
      }

      const queueDepth = this.queue.getPendingCount(session.sessionKey);
      const transportState = this.queue.getTransportState(session.sessionKey, session.status);
      const info = [
        `Session: ${session.id}`,
        `Engine: ${session.engine}`,
        `Connector: ${session.connector || session.source}`,
        `Model: ${session.model || this.config.engines[session.engine as "claude" | "codex" | "antigravity" | "grok" | "pi" | "hermes" | "opencode" | "musecode"]?.model || "default"}`,
        `State: ${transportState}`,
        `Queue depth: ${queueDepth}`,
        `Created: ${session.createdAt}`,
        `Last activity: ${session.lastActivity}`,
        session.lastError ? `Last error: ${session.lastError}` : null,
      ].filter(Boolean).join("\n");

      await connector.replyMessage(target, info);
      return true;
    }

    if (text.startsWith("/model")) {
      const nextModel = text.slice("/model".length).trim();
      if (!nextModel) {
        await connector.replyMessage(target, "Usage: /model <model-name>");
        return true;
      }

      const session = getSessionBySessionKey(msg.sessionKey);
      if (!session) {
        await connector.replyMessage(target, "No active session for this conversation.");
        return true;
      }

      updateSession(session.id, {
        model: nextModel,
        lastActivity: new Date().toISOString(),
      });
      await connector.replyMessage(target, `Model updated to \`${nextModel}\` for this session.`);
      return true;
    }

    if (text === "/doctor" || text.startsWith("/doctor ")) {
      const connectors = Array.from(this.connectorProvider().values());
      const connectorLines = connectors.length > 0
        ? connectors.map((candidate) => {
            const health = candidate.getHealth();
            return `- ${candidate.name}: ${health.status}${health.detail ? ` (${health.detail})` : ""}`;
          })
        : ["- none"];
      const info = [
        `Default engine: ${this.config.engines.default}`,
        `Claude: ${this.config.engines.claude.model}`,
        `Codex: ${this.config.engines.codex.model}`,
        ...(this.config.engines.antigravity ? [`Antigravity: ${this.config.engines.antigravity.model ?? "Gemini 3.5 Flash (Medium)"}`] : []),
        ...(this.config.engines.grok ? [`Grok: ${this.config.engines.grok.model ?? "grok-build"}`] : []),
        "Connectors:",
        ...connectorLines,
      ].join("\n");
      await connector.replyMessage(target, info);
      return true;
    }

    if (text.startsWith("/cron")) {
      return this.handleCronCommand(text, connector, target);
    }

    return false;
  }

  resetSession(sessionKey: string): void {
    const session = getSessionBySessionKey(sessionKey);
    if (session) {
      // Tear down any live/warm engine process before deleting or preserving the session.
      for (const engine of this.engines.values()) {
        if (isInterruptibleEngine(engine)) {
          engine.kill(session.id, SESSION_RESET_INTERRUPTION_REASON);
        }
      }
      this.queue.clearQueue(session.sessionKey || session.sourceRef || session.id);
      // `/new` is this chat's reset: what waited is closed with it, and its senders are told, before the rows go.
      droppedSendsOf(session.id, closeQueueRows(session.id)).tell({ cause: "new-chat" });
      ptySnapshotStore.deleteSync(session.id);
      // A session detached from a Todo is kept like a linked one: its detachment is the link of record.
      if (session.workItemId || hasTodoDetachmentRow(session.id)) {
        const unresolved = !session.attemptOutcome || session.status === "running" || session.status === "waiting";
        updateSession(session.id, {
          // Detach the retained evidence from the connector thread so /new still
          // creates a fresh conversational session on the next message.
          sessionKey: `archived:${session.id}`,
          ...(unresolved ? {
            status: "interrupted" as const,
            attemptOutcome: "interrupted" as const,
            lastError: SESSION_RESET_INTERRUPTION_REASON,
          } : {}),
          lastActivity: new Date().toISOString(),
        });
        if (session.workItemId) reconcileWorkItem(session.workItemId);
        logger.info(`Preserved linked session ${session.id} as Todo execution evidence`);
        return;
      }
      endSessionAllowance(session);
      deleteSession(session.id);
      // Remove any per-session Codex CODEX_HOME overlay (no-op for non-codex
      // sessions). Safe here because the session is ending — the thread rollout
      // under it is no longer needed. Idempotent.
      removeCodexSessionHome(session.id);
      logger.info(`Deleted session ${session.id}`);
    }
  }

  private async handleCronCommand(text: string, connector: Connector, target: Target): Promise<boolean> {
    const [_, subcommand = "", ...rest] = text.split(/\s+/);
    const arg = rest.join(" ").trim();

    if (!subcommand || subcommand === "list") {
      const jobs = loadJobs();
      if (jobs.length === 0) {
        await connector.replyMessage(target, "No cron jobs configured.");
        return true;
      }

      const lines = jobs.map((job) =>
        `- ${job.name} (${job.id}) — ${job.enabled ? "enabled" : "disabled"} — ${job.schedule}`,
      );
      await connector.replyMessage(target, ["Cron jobs:", ...lines].join("\n"));
      return true;
    }

    if (subcommand === "run") {
      if (!arg) {
        await connector.replyMessage(target, "Usage: /cron run <job-id-or-name>");
        return true;
      }
      const job = await triggerCronJob(arg);
      await connector.replyMessage(
        target,
        job ? `Triggered cron job "${job.name}".` : `Cron job "${arg}" not found.`,
      );
      return true;
    }

    if (subcommand === "enable" || subcommand === "disable") {
      if (!arg) {
        await connector.replyMessage(target, `Usage: /cron ${subcommand} <job-id-or-name>`);
        return true;
      }
      const job = setCronJobEnabled(arg, subcommand === "enable");
      await connector.replyMessage(
        target,
        job
          ? `Cron job "${job.name}" ${job.enabled ? "enabled" : "disabled"}.`
          : `Cron job "${arg}" not found.`,
      );
      return true;
    }

    await connector.replyMessage(target, "Usage: /cron [list|run|enable|disable] <job-id-or-name>");
    return true;
  }
}
