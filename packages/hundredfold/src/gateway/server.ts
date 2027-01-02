import { sweepNoteFiles } from "../notes/human/files.js";
import { resumeHoldChecks, startHoldCheck } from "../sessions/held/check/start.js";
import { setHoldCheckStarter } from "../sessions/held/turn-gate.js";
import http from "node:http";
import { resetCreditsOnGroupChange } from "../sessions/account-pin.js";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { WebSocketServer } from "ws";
import { calendarOn } from "../shared/calendar-config.js";
import type { GatewayEmit } from "../shared/gateway-events.js";
import type { HundredfoldConfig, Connector, Engine, SlackConnectorConfig, TelegramConnectorConfig, WhatsAppConnectorConfig } from "../shared/types.js";
import { loadConfig, normalizeClaudeEngineConfig } from "../shared/config.js";
import {
  exactEffortLevelsForModel,
  invalidateModelRegistry,
  musecodeEngineOptions,
  type PtyViewEngineName,
} from "../shared/models.js";
import { configureLogger, logger } from "../shared/logger.js";
import { reportRegistryFault } from "../shared/registry-fault.js";
import { CONNECTOR_ID_REQUIREMENTS, isValidConnectorId } from "../shared/connector-id.js";
import { scheduleFtsBackfill, recoverStaleSessions, settleLegacyWorkflowPhaseSessions, recoverStaleQueueItems, clearAllPartialMessages, getInterruptedSessions, listSessions, getSession, listAllSessionIds, listPendingQueueItemIdsForSession, getSessionBySessionKey, updateSession } from "../sessions/registry.js";
import { runtimeActivity, type RuntimeActivityInfo } from "../sessions/background-work.js";
import { onLimitProbeChange } from "../sessions/limit-probe.js";
import { createRuntimeActivityHandler } from "./runtime-activity.js";
import { getPackageVersion } from "../shared/version.js";
import { PRODUCT_NAME, productBanner } from "../shared/brand.js";
import { handleLostBackgroundTasks } from "../sessions/lost-background-tasks.js";
import { releaseEngineOnMove } from "../sessions/engine-move-release.js";
import { acknowledgeRestartRequesters, backgroundWorkAtShutdown, interruptRunningSessionsForShutdown, recordSessionsRunningAtBoot, resumeRestartInterruptedSessions } from "../sessions/restart-resume.js";
import { initDb } from "../shared/db.js";
import { SessionManager } from "../sessions/manager.js";
import { notifyOperatorChannel, recoverSessionDeliveryStateOnStartup } from "../sessions/callbacks.js";
import { operatorHears } from "../shared/operator-notification-target.js";
import { reviewHeldInterimRepliesOnTodoStatusChange, reviewHeldInterimReply } from "../sessions/held-replies.js";
import { InteractiveClaudeEngine } from "../engines/claude-interactive.js";
import { enforcePtyIdleCap, ptyIdleCapForHost, PtyLifecycleManager, type PtyLifecycleOpts } from "../engines/pty-lifecycle.js";
import { CodexEngine, startCodexSessionHomeSweeps } from "../engines/codex.js";
import { warnOpencodeInternalFallback } from "../engines/opencode-internal-fallback.js";
import { CodexInteractiveEngine } from "../engines/codex-interactive.js";
import { createAntigravityEnginePair } from "../engines/antigravity-runtime.js";
import { PiEngine } from "../engines/pi.js";
import { OpencodeEngine } from "../engines/opencode.js";
import { OpencodeSupportInstall } from "../engines/opencode-support-install.js";
import { createMusecodeEnginePair } from "./musecode-view.js";
import { OpencodeServerPool, opencodeMode } from "../engines/opencode-server.js";
import { resolveCommandTimeoutMs } from "../engines/opencode-command-timeout.js";
import { OpencodeInteractiveEngine } from "../engines/opencode-interactive.js";
import { resolveSessionEngineMcp } from "../sessions/engine-run-mcp.js";
import { GrokEngine } from "../engines/grok.js";
import { GrokInteractiveEngine } from "../engines/grok-interactive.js";
import { HermesAcpEngine } from "../engines/hermes-acp.js";
import { HermesInteractiveEngine } from "../engines/hermes-interactive.js";
import type { PtyViewEngine } from "../engines/pty-view-engine.js";
import { startBackgroundRefreshes } from "./background-refresh.js";
import { opencodeAccountsReaderFor } from "./opencode-account-reach.js";
import { startBoardWalk } from "../board-walk/walk.js";
import { boardWalkCronHandler } from "../board-walk/job.js";
import { setCronActionHandler } from "../cron/actions.js";
import { describeSeed, seedBoardWalk } from "../board-walk/seed.js";
import { installTodoCommentRouting } from "./todo-comment-routing.js";
import { installPersonalEmployeeGuard } from "./org-personal.js";
import { installBoardHooks, stopBoardHooks } from "../board-hooks/index.js";
import { HookRegistry } from "./hook-registry.js";
import { readGatewayInfo, recordedByAnotherHome, gatewayBaseUrl } from "./gateway-info.js";
import { updateGatewayPtyPids, writeGatewayInfo } from "./gateway-info-writer.js";
import { authenticateGatewayRequest, authRequiredForRequest, ensureGatewayAuthToken, setListeningHost, shouldRequireGatewayAuth, validateGatewayExposure, verifyGatewayAuth } from "./auth.js";
import { admissionCheck, dropSockets, logSignInState, signInTurnedOn } from "./sign-in-state.js";
import { reconcileWorkItemsOnStartup, startWorkItemReconciler } from "../work-items/reconcile.js";
import { registerLiveSessionQueue } from "../sessions/owed-turns.js";
import { setTodoLiveEmitter, setTodoStatusChangeListener } from "../work-items/live-events.js";
import { setDecisionCardEmitter } from "../decisions/cards.js";
import { redeliverPendingOwnerAnswers, setDecisionContextProvider } from "../decisions/service.js";
import { cleanupSessionSettings } from "../shared/claude-settings.js";
import { bootClaudeProfiles } from "./claude-profile-boot.js";
import { readHostAsset } from "../shared/host-assets.js";
import { setEnv } from "../shared/codename-env.js";
import { GATEWAY_INFO_FILE, HOOK_RELAY_SCRIPT, HUNDREDFOLD_HOME, HUNDREDFOLD_HOME_IDENTITY, CLAUDE_SETTINGS_DIR, RESTART_RECORD_FILE } from "../shared/paths.js";
import { reapableGatewayPids } from "./process-home.js";
import { enforceOwnerOnlyDirectory, pathIsOwnerOnly } from "../shared/owner-only.js";
import { calendarServices, emitTodoProjectionEvent, interruptSessionTurn, isSameOriginBrowserRequest, resumePendingWebQueueItems, sessionsHoldingEngineCapacity, type ApiContext } from "./api.js";
import { startTodoSweeps } from "./todo-sweeps.js";
import { CalendarRepair } from "../calendar/repair-service.js";
import { startOperatorAccountSync } from "../calendar/operator-account-sync.js";
import { startCalendarRealtime } from "./calendar-realtime.js";
import { hidesSessionSocket } from "./private-session-gate.js";
import { calendarCronHandler } from "../calendar/runs/job.js";
import { calendarRunsOf, followGoogle, turnCalendarJobOn } from "./calendar-runs.js";
import { installCalendarHooks } from "../calendar/hooks/dispatcher.js";
import { CalendarNotices } from "../calendar/notices.js";
import { memberIdOf } from "../work-items/member-identity.js";
import { startTodoTreeWake } from "./todo-tree-wake.js";
import { startTodoQuietWatch } from "./todo-quiet-watch.js";
import { startMemoryRuntime } from "../memory/runtime.js";
import { startMemorySweep } from "../memory/sweep.js";
import { memoryOn, warnAboutMemoryProblems } from "../shared/memory-config.js";
import { startLateralSendWatch } from "./lateral-send-watch.js";
import { createGatewayRequestHandler } from "./request-handler.js";
import { watchEventLoop } from "./stall-watch.js";
import { sessionCommGuards, LATERAL_MAX_HOPS } from "./session-comm-guards.js";
import { rejectCrossOriginUpgrade, rejectPtyUpgrade, rejectUnverifiedIdentifiedUpgradeCaller } from "./upgrade-guards.js";
import { requestPerson } from "../accounts/request-account.js";
import { isReadBy, operatorMessages, socketReader, tellOwnersOfAccess } from "../calendar/privacy/feed.js";
import { memoryMessages, setMemoryEmitter } from "../memory/live.js";
import { routeConnectorMessage } from "./connector-route.js";
import { behindRequest } from "../calendar/privacy/session-people.js";
import { CALLER_SESSION_HEADER, prepareSessionCapabilityKey, TOOL_CALL_HEADER } from "../mcp/identity.js";
import { browserOffNotice, cleanupMcpConfigFile, sweepOrphanMcpConfigFiles } from "../mcp/resolver.js";
import { startStatusReconciler } from "./status-reconciler.js";
import { webTurnSurface } from "./web-session-dispatch.js";
import { startSessionSchedulers } from "./session-schedulers.js";
import { startScheduledMessageTicker } from "../sessions/scheduled-message-ticker.js";
import { startTodoDoneArchive, todoArchiveEnv } from "./todo-done-archive.js";
import { armHundredfoldAttachGate, holdForBootAttachArm } from "../mcp/attachment.js";
import { createUnclaimedStopSync } from "./external-turns.js";
import { claudeSpendLedger } from "./claude-spend-ledger.js";
import { pickEncoding, isCompressibleExt, compressBuffer, compressStream, type Encoding } from "./compress.js";
import { APP_FRAME_FILE, asksForAppFrame } from "../shared/app-frame-policy.js";
import { appFrameHeaders } from "./app-frame-page.js";
import { MIME_TYPES } from "./static-mime.js";
import { attachPtyWebSocket } from "./pty-ws.js";
import { createShellTerminalEngine } from "../terminals/shell-engine.js";
import { isTerminalSession } from "../terminals/session.js";
import { createVoiceRuntime } from "../voice/runtime.js";
import { shutdownTts } from "../tts/tts-stream.js";

import { startWsHeartbeat, trackHeartbeat } from "./ws-heartbeat.js";
import { ensureFilesDir, cleanupOldUploads } from "./files.js";
import { setDictationConfig } from "../voice/dictation.js";
import { noticeFileTexts } from "../notes/human/notice.js";
import { tellNoteChanged } from "../notes/human/events.js";
import { dropUnfinishedCopies, purgeExpiredNotes } from "../notes/human/purge.js";
import { sweepReads } from "../notes/human/agent-reads.js";
import { liveNotesOf } from "../notes/human/api.js";
import { createNoteSockets, noteSocketId } from "../notes/human/socket.js";
import { watchNotesOfAccounts } from "../notes/human/account-watch.js";
import { notesOn } from "../shared/notes-config.js";
import { startWatchers, stopWatchers, syncSkillSymlinks } from "./watcher.js";
import { workGrantsOn } from "../work-grants/config.js";
import { followSkillSwitches } from "./follow-skill-switches.js";
import { setWorkGrantsSwitch } from "../work-grants/skill.js";
import { startWorkGrants } from "../work-grants/start.js";
import { gatewayWatchCallbacks } from "./watch-callbacks.js";
import { createAppSharedChannel, matchAppSharedPath } from "./apps-shared-ws.js";
import { createAccountsRuntime } from "../accounts/runtime.js";
import { isKnownDepartmentSlug } from "./departments-api.js";
import { routeMemberUpgrade, startMemberSocketSweep } from "../accounts/member-upgrade.js";
import { retirePlugins } from "../shared/retired-plugins.js";
import { stopAppRuntime } from "../apps/runtime.js";
import { failAbandonedSideSessions, startApps } from "./apps-boot.js";
import { SlackConnector } from "../connectors/slack/index.js";
import { DiscordConnector, type DiscordConnectorConfig } from "../connectors/discord/index.js";
import { WhatsAppConnector } from "../connectors/whatsapp/index.js";
import { TelegramConnector } from "../connectors/telegram/index.js";
import { notifyDispatchScheduleChanged } from "../work-items/dispatch-schedule-changes.js";
import { loadJobs } from "../cron/jobs.js";
import { removeRetiredExperimentCheckInJobs } from "../cron/retired-jobs.js";
import { startScheduler, stopScheduler } from "../cron/scheduler.js";
import { orgRegistry, refreshOrg } from "./org-registry.js";

/** Operator alert for the hundredfold-attachment smoke gate (muted by `notifications.events.mcpAttach: false`). */
const notifyMcpAttach = (message: string, onResult?: (sent: boolean) => void): void => notifyOperatorChannel(message, onResult, "mcpAttach");
/** The loopback URL the boot exports for this gateway (the probe talks to this very server). */
const attachProbeGatewayUrl = (): string => process.env.HUNDREDFOLD_GATEWAY_URL!; // footgun: ok the gateway's own exported URL, read where it was already read before


const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/** Records that boot already tightened HUNDREDFOLD_HOME once, so an operator who
 *  deliberately re-widens it afterwards is warned rather than silently overridden. */
const OWNER_ONLY_HEAL_MARKER = path.join(HUNDREDFOLD_HOME, ".owner-only-healed");

// Extract the lowercased hostname from a Host header (or any host[:port]
// string), tolerating IPv6 brackets and missing ports. Returns null if unparseable.
function hostnameOf(hostHeader: string | undefined): string | null {
  if (!hostHeader) return null;
  try {
    return new URL(`http://${hostHeader}`).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function isAllowedCorsOrigin(origin: string | undefined, requestHost?: string): boolean {
  if (!origin) return true;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host === "127.0.0.1" || host === "0.0.0.0" || host === "::1" || host === "[::1]") {
    return true;
  }
  // Same-origin requests: when the dashboard is served by this same gateway over
  // Tailscale/LAN, the browser's Origin host matches the request's Host header.
  // (Browsers attach Origin on same-origin POST/PUT/etc., so without this remote
  // message sends 403 even though the page itself loaded fine.) Reflecting only an
  // exact host match keeps arbitrary cross sites (evil.example) rejected.
  const reqHostname = hostnameOf(requestHost);
  if (reqHostname && reqHostname === host) return true;
  return false;
}

type RuntimeActivitySource = {
  onRuntimeActivity?: (cb: (sessionId: string, info: RuntimeActivityInfo | null) => void) => void;
};

type ServeStaticOptions = {
  compress?: (encoding: Encoding, input: Buffer) => Buffer;
  compressionCache?: {
    entries: Map<string, Buffer>;
    totalBytes: number;
  };
  compressionCacheMaxEntries?: number;
  compressionCacheMaxBytes?: number;
};

const DEFAULT_COMPRESSED_ASSET_CACHE_MAX_ENTRIES = 256;
const DEFAULT_COMPRESSED_ASSET_CACHE_MAX_BYTES = 32 * 1024 * 1024;
const compressedAssetCache = {
  entries: new Map<string, Buffer>(),
  totalBytes: 0,
};

export function serveStatic(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  webDir: string,
  options: ServeStaticOptions = {},
): boolean {
  if (!fs.existsSync(webDir)) return false;

  // Strip query string before resolving file path
  const asked = (req.url || "/").split("?")[0];
  const urlPath = asksForAppFrame(asked) ? `/${APP_FRAME_FILE}` : asked;
  let filePath = path.join(webDir, urlPath);
  if (filePath.endsWith("/")) filePath = path.join(filePath, "index.html");

  // Prevent directory traversal
  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(path.resolve(webDir))) {
    res.writeHead(403);
    res.end("Forbidden");
    return true;
  }

  // Hashed assets (Vite emits /assets/<name>-<hash>.<ext>) are content-addressed
  // — safe to cache forever. Everything else (index.html, root files) must
  // revalidate so the user picks up new hash refs after a deploy. Without this,
  // iOS Safari over Tailscale caches HTML indefinitely and serves stale JS/CSS.
  const isHashedAsset = urlPath.startsWith("/assets/");
  const cacheControl = isHashedAsset
    ? "public, max-age=31536000, immutable"
    : "no-cache";

  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    if (urlPath.startsWith("/assets/")) {
      res.writeHead(404, {
        "Content-Type": "text/plain",
        "Cache-Control": "no-store",
      });
      res.end("Not found");
      return true;
    }

    // SPA fallback to index.html for client-side routing
    const indexPath = path.join(webDir, "index.html");
    if (fs.existsSync(indexPath)) {
      res.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-cache" });
      fs.createReadStream(indexPath).pipe(res);
      return true;
    }
    return false;
  }

  const ext = path.extname(resolved);
  const contentType = MIME_TYPES[ext] || "application/octet-stream";
  const enc = isCompressibleExt(ext) ? pickEncoding(req.headers["accept-encoding"]) : null;
  const headers: Record<string, string> = {
    "Content-Type": contentType,
    "Cache-Control": cacheControl,
    ...appFrameHeaders(webDir, resolved, req),
  };
  if (enc) {
    headers["Content-Encoding"] = enc;
    headers["Vary"] = "Accept-Encoding";
    res.writeHead(200, headers);
    if (isHashedAsset) {
      const key = `${resolved}\0${fs.statSync(resolved).mtimeMs}\0${enc}`;
      const cache = options.compressionCache ?? compressedAssetCache;
      let compressed = cache.entries.get(key);
      if (!compressed) {
        compressed = (options.compress ?? compressBuffer)(enc, fs.readFileSync(resolved));
        const maxEntries = options.compressionCacheMaxEntries ?? DEFAULT_COMPRESSED_ASSET_CACHE_MAX_ENTRIES;
        const maxBytes = options.compressionCacheMaxBytes ?? DEFAULT_COMPRESSED_ASSET_CACHE_MAX_BYTES;
        if (maxEntries > 0 && compressed.byteLength <= maxBytes) {
          while (
            cache.entries.size >= maxEntries
            || cache.totalBytes + compressed.byteLength > maxBytes
          ) {
            const oldestKey = cache.entries.keys().next().value;
            if (oldestKey === undefined) break;
            const oldest = cache.entries.get(oldestKey);
            cache.entries.delete(oldestKey);
            cache.totalBytes -= oldest?.byteLength ?? 0;
          }
          cache.entries.set(key, compressed);
          cache.totalBytes += compressed.byteLength;
        }
      }
      res.end(compressed);
      return true;
    }
    fs.createReadStream(resolved).pipe(compressStream(enc)).pipe(res);
    return true;
  }
  res.writeHead(200, headers);
  fs.createReadStream(resolved).pipe(res);
  return true;
}

/** A connector declaration with its id resolved — the one runtime shape. */
export interface NormalizedConnector {
  id: string;
  type: string;
  employee?: string;
  /** Config handed to the connector constructor (always carries `id`). */
  config: Record<string, unknown>;
}

/** When a legacy top-level connector counts as configured. */
const LEGACY_ENABLED: Record<string, (config: any) => boolean> = {
  slack: (config) => Boolean(config.appToken && config.botToken),
  discord: (config) => Boolean(config.botToken),
  telegram: (config) => Boolean(config.botToken),
  whatsapp: () => true,
};

/**
 * Flatten both config forms into one list: the legacy top-level connectors
 * (`connectors.slack`, …) become instances whose id defaults to their type,
 * followed by the explicitly named `connectors.instances[]`.
 */
export function connectorInstancesFromConfig(config: HundredfoldConfig): NormalizedConnector[] {
  const declared = (config.connectors ?? {}) as Record<string, any>;
  const instances: NormalizedConnector[] = [];
  const seen = new Set<string>();

  const add = (id: unknown, type: string, raw: Record<string, unknown>): void => {
    if (!isValidConnectorId(id)) {
      throw new Error(`Invalid connector instance id ${JSON.stringify(id)}: ${CONNECTOR_ID_REQUIREMENTS}`);
    }
    if (seen.has(id)) {
      logger.warn(`Duplicate connector instance id "${id}", skipping`);
      return;
    }
    seen.add(id);
    const connectorConfig: Record<string, unknown> = { ...raw, id };
    instances.push({ id, type, employee: raw.employee as string | undefined, config: connectorConfig });
  };

  for (const [type, enabled] of Object.entries(LEGACY_ENABLED)) {
    const raw = declared[type];
    if (raw && enabled(raw)) add(type, type, raw);
  }

  for (const instance of declared.instances ?? []) {
    const { id, type, ...rest } = instance;
    if (id === undefined || id === null || !type) {
      logger.warn(`Skipping connector instance without id or type`);
      continue;
    }
    add(id, type, rest);
  }

  return instances;
}

/** The only place a connector is constructed. Throws on an unknown type. */
export function createConnector(instance: NormalizedConnector): Connector {
  const config = instance.config;
  switch (instance.type) {
    case "slack":
      return new SlackConnector(config as unknown as SlackConnectorConfig, {
        hasSession: (sessionKey) => getSessionBySessionKey(sessionKey) !== undefined,
      });
    case "discord":
      return new DiscordConnector(config as unknown as DiscordConnectorConfig);
    case "telegram":
      return new TelegramConnector(config as unknown as TelegramConnectorConfig);
    case "whatsapp":
      return new WhatsAppConnector(config as unknown as WhatsAppConnectorConfig);
    default:
      throw new Error(`Unknown connector type "${instance.type}" for instance "${instance.id}"`);
  }
}

interface ReloadConnectorRegistryOptions {
  connectorMap: Map<string, Connector>;
  loadInstances: () => NormalizedConnector[];
  initConnector: (instance: NormalizedConnector) => Promise<void>;
  describeConnector: (instance: NormalizedConnector) => string;
}

/** Reload a live connector registry from freshly normalized declarations. */
export async function reloadConnectorRegistry({
  connectorMap,
  loadInstances,
  initConnector,
  describeConnector,
}: ReloadConnectorRegistryOptions): Promise<{ started: string[]; stopped: string[]; errors: string[] }> {
  const instances = loadInstances();
  const started: string[] = [];
  const stopped: string[] = [];
  const errors: string[] = [];

  for (const [id, connector] of [...connectorMap.entries()]) {
    try {
      await connector.stop();
      connectorMap.delete(id);
      stopped.push(id);
      logger.info(`Stopped connector "${id}" for reload`);
    } catch (err) {
      errors.push(`Failed to stop ${id}: ${err instanceof Error ? err.message : err}`);
    }
  }

  for (const instance of instances) {
    // A connector that refused to stop is still live — leave it alone.
    if (connectorMap.has(instance.id)) continue;
    try {
      await initConnector(instance);
      started.push(instance.id);
      logger.info(`Started ${describeConnector(instance)}`);
    } catch (err) {
      errors.push(`Failed to start "${instance.id}": ${err instanceof Error ? err.message : err}`);
      logger.error(`Failed to start ${describeConnector(instance)}: ${err instanceof Error ? err.message : err}`);
    }
  }

  return { started, stopped, errors };
}

/** Boot-time startup. Returns without awaiting any `start()`, so a hung handshake cannot delay the HTTP listen. */
export function startConnectorInstances(instances: NormalizedConnector[], initConnector: (instance: NormalizedConnector) => Promise<void>, describeConnector: (instance: NormalizedConnector) => string): void {
  for (const instance of instances) {
    try {
      initConnector(instance).catch((err) => logger.error(`Failed to start ${describeConnector(instance)}: ${err instanceof Error ? err.message : err}`));
      logger.info(`Starting ${describeConnector(instance)}`);
    } catch (err) {
      logger.error(`Failed to initialize ${describeConnector(instance)}: ${err instanceof Error ? err.message : err}`);
    }
  }
}

export type GatewayCleanup = () => Promise<void>;

export async function startGateway(
  config: HundredfoldConfig,
): Promise<GatewayCleanup> {
  const bootId = randomUUID().slice(0, 8);

  // Configure logging
  configureLogger({
    level: config.logging.level,
    stdout: config.logging.stdout,
    file: config.logging.file,
  });

  const gatewayName = config.portal?.portalName || PRODUCT_NAME;
  logger.info(productBanner(getPackageVersion()));
  logger.info(`Starting ${gatewayName} gateway (boot ${bootId}, pid ${process.pid})...`);
  if (config.engines.opencode) warnOpencodeInternalFallback();
  retirePlugins(HUNDREDFOLD_HOME);

  // Initialize database and recover any sessions stuck from a previous run
  initDb();
  ensureFilesDir();
  // Retention: drop session-upload buckets older than 30 days on boot, then daily.
  try { cleanupOldUploads(30); } catch { /* best-effort */ }
  const uploadCleanupTimer = setInterval(() => {
    try { cleanupOldUploads(30); } catch { /* best-effort */ }
  }, 24 * 60 * 60 * 1000);
  uploadCleanupTimer.unref?.();
  // Retention: sweep per-session Codex CODEX_HOME overlays on boot, then daily. An
  // overlay goes once its config.toml (rewritten every turn) is 14 days stale, or —
  // when that stamp is missing — once no session row claims it. The keep-list is
  // EVERY session row: archived and workflow-phase sessions resume too, and
  // listSessions() hides both.
  startCodexSessionHomeSweeps({ listSessionIds: listAllSessionIds });
  // Same for per-session --mcp-config temp files: they live as long as the PTY, so
  // a hard kill can orphan them. Keep one for every session the registry still lists.
  try {
    const swept = sweepOrphanMcpConfigFiles(listSessions().map((s) => s.id));
    if (swept > 0) logger.info(`Swept ${swept} orphaned MCP config file(s)`);
  } catch { /* best-effort */ }
  // Write the restart record for anything the previous process did not record
  // itself, before the sweeps below settle those rows and lose the evidence.
  const restartRecordGateway = { bootId, gatewayVersion: getPackageVersion() };
  const staleAtBoot = recordSessionsRunningAtBoot(restartRecordGateway);
  if (staleAtBoot.cleanShutdownBootId) {
    logger.info(`Previous gateway (boot ${staleAtBoot.cleanShutdownBootId}) shut down cleanly and recorded its interrupted sessions in ${RESTART_RECORD_FILE}`);
  }
  if (staleAtBoot.recorded.length > 0) {
    logger.warn(`${staleAtBoot.recorded.length} session(s) were still running or waiting to retry from the previous gateway${staleAtBoot.cleanShutdownBootId ? "" : ", which did not shut down cleanly"}; recorded in ${RESTART_RECORD_FILE}`);
  }
  const recovered = recoverStaleSessions();
  if (recovered > 0) {
    logger.info(`Recovered ${recovered} stale session(s) — marked as "interrupted" for resume`);
  }
  const settledPhases = settleLegacyWorkflowPhaseSessions();
  if (settledPhases > 0) logger.info(`Settled ${settledPhases} Workflow phase session(s) left running by a previous version`);
  // GRS-003a split-brain fix: the sessions just flipped running→interrupted above, so any
  // work item still marked `executing` on the strength of one of those sessions is now stale.
  // Re-derive work-item status from linked-session evidence. Best-effort and idempotent, and
  // the 20s periodic reconciler (startWorkItemReconciler) covers it anyway — so it is DEFERRED
  // past server.listen() (see the setImmediate below) to let the gateway accept requests first
  // instead of blocking boot on an O(active work items) synchronous re-derivation.

  // Log resumable sessions so operators know what can be picked up
  const resumable = getInterruptedSessions();
  if (resumable.length > 0) {
    logger.info(`${resumable.length} interrupted session(s) available for resume:`);
    for (const s of resumable) {
      logger.info(`  - ${s.id} (engine: ${s.engine}, employee: ${s.employee || "none"}, engineSessionId: ${s.engineSessionId})`);
    }
  }
  const recoveredQueue = recoverStaleQueueItems();
  if (recoveredQueue > 0) {
    logger.info(`Recovered ${recoveredQueue} in-flight queue item(s) from previous run — reset to pending`);
  }
  // Resolve gateway port/host early so boot artifacts (gateway.json) can record it.
  const port = config.gateway.port || 7777;
  const host = config.gateway.host || "127.0.0.1";
  const exposure = validateGatewayExposure(config);
  if (!exposure.ok) throw new Error(exposure.error);
  setListeningHost(host);
  // The instance holds the gateway token, connector secrets and every session
  // transcript. Report when something else can read it — a broad ACE inherited
  // from the profile on Windows, or group/other bits on POSIX.
  //
  // On POSIX this self-heals ONCE. `hundredfold setup` now restricts the home, but every
  // instance created before that ran is 0755 (mkdir under a 022 umask), so without
  // a heal those operators would get this warning on every boot forever. chmod 700
  // on a directory we own is cheap, reversible, and exactly what setup does.
  //
  // Windows is warn-only, and the asymmetry is deliberate: repairing there means
  // /inheritance:r, which strips ACEs an operator may have granted on purpose (a
  // sandboxed engine account that needs to read config), and doing that silently
  // under a running install could break it.
  //
  // Once, not every boot: a marker records the attempt, so an operator who
  // deliberately re-widens the directory is told rather than overridden.
  //
  // Deliberately BEFORE ensureGatewayAuthToken below: on a pre-existing 0755 home
  // the other order materializes the token while the directory is still
  // group-readable, then tightens it.
  if (!pathIsOwnerOnly(HUNDREDFOLD_HOME)) {
    const healed = process.platform !== "win32" && !fs.existsSync(OWNER_ONLY_HEAL_MARKER)
      && enforceOwnerOnlyDirectory(HUNDREDFOLD_HOME);
    if (healed) {
      try { fs.writeFileSync(OWNER_ONLY_HEAL_MARKER, new Date().toISOString(), { mode: 0o600 }); } catch { /* best effort */ }
      logger.info(
        `Restricted ${HUNDREDFOLD_HOME} to owner-only (0700). It held the gateway token, connector `
        + `secrets and session history while group/other-readable. Done once; re-widen it and `
        + `this becomes a warning rather than a repair.`,
      );
    } else {
      logger.warn(
        `Instance directory ${HUNDREDFOLD_HOME} is readable beyond your account — the gateway token, `
        + `connector secrets and session history are exposed to those principals. `
        + `Restrict it with ${process.platform === "win32"
          ? `icacls "${HUNDREDFOLD_HOME}" /inheritance:r /grant:r "%USERNAME%:(OI)(CI)(F)"`
          : `chmod 700 "${HUNDREDFOLD_HOME}"`}`,
      );
    }
  }

  const gatewayAuthToken = ensureGatewayAuthToken(HUNDREDFOLD_HOME);
  prepareSessionCapabilityKey(logger);
  logSignInState(config);

  // Expose the auth token + base URL to spawned sessions. Every engine builds its
  // child PTY env by spreading `process.env`, so an in-session agent inherits these
  // and can dispatch/poll child sessions in one curl instead of hunting for the
  // token. Same trust boundary as the 0600 gateway.json it already came from.
  // gatewayBaseUrl maps a wildcard bind (0.0.0.0) to 127.0.0.1 and keeps a specific
  // host as-is, so the URL is always reachable from the child.
  setEnv(process.env, "GATEWAY_TOKEN", gatewayAuthToken); // footgun: ok exported to spawned sessions, see above
  setEnv(process.env, "GATEWAY_URL", gatewayBaseUrl({ port, host })); // footgun: ok exported to spawned sessions, see above
  // Name the home that binding belongs to, so a command a session points at another
  // home (HUNDREDFOLD_HOME=<sandbox> hundredfold start) can tell the binding it inherited is not its own.
  setEnv(process.env, "BINDING_HOME", HUNDREDFOLD_HOME_IDENTITY); // footgun: ok exported to spawned sessions beside HUNDREDFOLD_GATEWAY_URL above, which every engine reads from process.env

  // Normalize claude engine config (idempotent — loadConfig already normalized it)
  const claudeCfg = normalizeClaudeEngineConfig(config.engines.claude);

  // Reap any orphaned PTYs from a prior crashed run before writing the fresh gateway.json.
  const oldInfo = readGatewayInfo(GATEWAY_INFO_FILE);
  if (recordedByAnotherHome(oldInfo, HUNDREDFOLD_HOME_IDENTITY)) {
    logger.warn(`gateway.json was written by the instance at ${oldInfo!.home}; not reaping its pids`);
  }
  for (const pid of reapableGatewayPids(oldInfo)) {
    try {
      process.kill(pid, "SIGTERM");
      logger.info(`Reaping stale pid ${pid} from prior gateway`);
    } catch (err: unknown) {
      // ESRCH = no such process — already gone, which is the normal case.
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ESRCH") {
        logger.warn(`Unexpected error reaping stale pid ${pid}: ${err instanceof Error ? err.message : err}`);
      }
    }
  }

  // Write gateway connection info (port + hook secret + pid) for hook-relay discovery.
  const gatewayInfo = writeGatewayInfo(GATEWAY_INFO_FILE, { port, host, pid: process.pid, token: gatewayAuthToken, home: HUNDREDFOLD_HOME_IDENTITY });

  // Hook registry — shared by the interactive engine and the internal hook route.
  const hookRegistry = new HookRegistry();

  // Claude engine — InteractiveClaudeEngine (PTY): runs all work turns
  // (chat, employees, cron, child sessions) AND backs the live xterm CLI view.

  // Copy hook-relay asset next to HUNDREDFOLD_HOME so PTY-spawned Claude can find it.
  const relayCandidates = [
    path.join(__dirname, "..", "..", "..", "assets", "hook-relay.mjs"),
    path.join(__dirname, "..", "..", "assets", "hook-relay.mjs"),
    path.join(__dirname, "..", "assets", "hook-relay.mjs"),
  ];
  try {
    const relaySrc = relayCandidates.find((p) => fs.existsSync(p));
    if (relaySrc) {
      fs.writeFileSync(HOOK_RELAY_SCRIPT, readHostAsset(relaySrc));
    } else {
      logger.warn(`hook-relay.mjs asset not found in any candidate location; interactive Claude hooks may not work`);
    }
  } catch (err) {
    logger.warn(`Failed to copy hook-relay.mjs: ${err instanceof Error ? err.message : err}`);
  }

  bootClaudeProfiles(() => currentConfig);
  // A version of an engine nobody has tried is tried before a held turn runs on it (sessions/held/check).
  resumeHoldChecks();
  setHoldCheckStarter((engine, version) => startHoldCheck(engine, version));

  // Orphan-PTY tracking spans all interactive engines.
  // Declared as a hoisted function so the lifecycle callbacks below can reference
  // the not-yet-constructed managers (only invoked later, on adopt/cleanup).
  let codexLifecycle: PtyLifecycleManager | undefined;
  let antigravityLifecycle: PtyLifecycleManager | undefined;
  let grokLifecycle: PtyLifecycleManager | undefined;
  let hermesLifecycle: PtyLifecycleManager | undefined;
  let opencodeServerLifecycle: PtyLifecycleManager | undefined;
  let opencodeViewPids: () => number[] = () => [];
  const ptyLifecycles: PtyLifecycleManager[] = [];
  let enforcingGlobalIdleCap = false;
  function refreshPtyPids(): void {
    try {
      // Every lifecycle the gateway made, so an engine's terminal is tracked by being made through createPtyLifecycle.
      const pids = [...ptyLifecycles.flatMap((lifecycle) => lifecycle.livePids()), ...opencodeViewPids()];
      updateGatewayPtyPids(GATEWAY_INFO_FILE, pids.filter((pid) => pid > 0));
      // A Windows terminal has no pid until its console connects, which it does or fails to do within 5 seconds.
      if (pids.includes(0)) setTimeout(refreshPtyPids, 1000).unref();
    } catch { /* best effort */ }
  }
  function enforceGlobalIdleCap(): void {
    if (enforcingGlobalIdleCap) return;
    enforcingGlobalIdleCap = true;
    try {
      enforcePtyIdleCap(ptyLifecycles, (hostKey) => ptyIdleCapForHost(claudeCfg, hostKey));
    } finally {
      enforcingGlobalIdleCap = false;
    }
  }
  function createPtyLifecycle(opts: Omit<PtyLifecycleOpts, "maxLivePtys" | "onIdleStateChange">): PtyLifecycleManager {
    const lifecycle = new PtyLifecycleManager({
      ...opts,
      maxLivePtys: claudeCfg.maxLivePtys!,
      enforceLocalCap: false,
      onIdleStateChange: enforceGlobalIdleCap,
    });
    ptyLifecycles.push(lifecycle);
    return lifecycle;
  }

  const claudeLifecycle: PtyLifecycleManager = createPtyLifecycle({
    onAdopt: () => refreshPtyPids(),
    onCleanup: (id) => {
      cleanupSessionSettings(CLAUDE_SETTINGS_DIR, id);
      // The --mcp-config temp file stays on the PTY's command line for its whole
      // life (a cold respawn re-reads it), so it dies with the PTY, not the turn.
      cleanupMcpConfigFile(id);
      hookRegistry.unregister(id);
      refreshPtyPids();
    },
  });
  const interactiveClaudeEngine = new InteractiveClaudeEngine(claudeLifecycle, hookRegistry, {
    autoApproveSafetyPrompts: claudeCfg.autoApproveSafetyPrompts,
    // Read live, not captured: config.yaml hot-reloads, so an edited `remote`
    // block takes effect on the next spawn rather than the next restart.
    remote: () => currentConfig.remote,
    // The reverse tunnel's forward-to end. Loopback on the gateway, so this is
    // the port the remote hook relay and MCP servers ultimately reach.
    gatewayPort: () => port,
    // Read live, like `remote`: whether a local session asks Claude Code for readable thinking.
    thinkingSummaries: () => currentConfig.engines.claude.thinkingSummaries !== false,
    // Read live too: whether Claude Code's own subagent tools are offered.
    disableSubagents: () => currentConfig.engines.claude.disableSubagents !== false,
    ledger: claudeSpendLedger((event, payload) => emit(event, payload)),
  });

  // Codex has two modes: headless `codex exec --json` for chat/default work
  // turns, and real `codex` TUI PTYs for the dashboard CLI view.
  codexLifecycle = createPtyLifecycle({
    onAdopt: () => refreshPtyPids(),
    onCleanup: () => refreshPtyPids(),
  });
  const codexInteractiveEngine = new CodexInteractiveEngine(codexLifecycle);

  // Antigravity mirrors Codex/Grok: supported stream-JSON print mode owns queued
  // work turns, while a separate PTY instance backs the dashboard terminal.
  antigravityLifecycle = createPtyLifecycle({
    onAdopt: () => refreshPtyPids(),
    onCleanup: () => refreshPtyPids(),
  });
  const { work: antigravityEngine, pty: antigravityInteractiveEngine } = createAntigravityEnginePair(antigravityLifecycle);
  grokLifecycle = createPtyLifecycle({
    onAdopt: () => refreshPtyPids(),
    onCleanup: () => refreshPtyPids(),
  });
  const grokInteractiveEngine = new GrokInteractiveEngine(grokLifecycle);
  hermesLifecycle = createPtyLifecycle({
    onAdopt: () => refreshPtyPids(),
    onCleanup: () => refreshPtyPids(),
  });
  const hermesInteractiveEngine = new HermesInteractiveEngine(hermesLifecycle);
  const piEngine = new PiEngine({
    // Same two live readers the interactive engine takes, and for the same
    // reason: pi is the second engine that can relocate a turn over SSH, so a
    // remote employee running on pi needs the `remote` block and the port the
    // reverse tunnel forwards to.
    remote: () => currentConfig.remote,
    gatewayPort: () => port,
  });
  // opencode server mode (engines.opencode.mode: server): one `opencode serve`
  // per session, registered like a warm PTY: a local server counts toward the
  // gateway's idle cap, a remote one only toward its host's own count, and
  // each host has an idle age on top. Nothing starts until
  // the mode is flipped; in the default `run` mode the pool stays empty.
  opencodeServerLifecycle = createPtyLifecycle({
    onAdopt: () => refreshPtyPids(),
    onCleanup: () => refreshPtyPids(),
  });
  const opencodeServers = new OpencodeServerPool(opencodeServerLifecycle, {
    remote: () => currentConfig.remote,
    gatewayPort: () => port,
    limits: () => currentConfig.engines.opencode?.server,
    bin: () => currentConfig.engines.opencode?.bin,
    disableFff: () => currentConfig.engines.opencode?.disableFff !== false,
    disableSubagents: () => currentConfig.engines.opencode?.disableSubagents !== false,
    commandTimeoutMs: () => resolveCommandTimeoutMs(currentConfig.engines.opencode),
    accounts: opencodeAccountsReaderFor(() => currentConfig),
  });
  // opencode 1.x's first-use install, run ahead of the first turn (engines/opencode-support-install.ts).
  const opencodeSupport = new OpencodeSupportInstall({ config: () => currentConfig });
  const opencodeEngine = new OpencodeEngine({
    // The same two live readers, for the same reason: opencode is the third
    // engine that can relocate a turn over SSH.
    remote: () => currentConfig.remote,
    gatewayPort: () => port,
    mode: () => opencodeMode(currentConfig.engines.opencode),
    disableFff: () => currentConfig.engines.opencode?.disableFff !== false,
    disableSubagents: () => currentConfig.engines.opencode?.disableSubagents !== false,
    commandTimeoutMs: () => resolveCommandTimeoutMs(currentConfig.engines.opencode),
    // The declared accounts, staged as provider blocks on every launch path.
    accounts: opencodeAccountsReaderFor(() => currentConfig),
    // A model's variants are its effort levels, and only those are ever sent.
    effortLevels: () => (model) => exactEffortLevelsForModel(currentConfig, "opencode", model),
    servers: opencodeServers,
    support: opencodeSupport,
  });
  const opencodeInteractiveEngine = new OpencodeInteractiveEngine(opencodeEngine, opencodeServers, {
    mode: () => opencodeMode(currentConfig.engines.opencode),
    bin: () => currentConfig.engines.opencode?.bin,
    disableFff: () => currentConfig.engines.opencode?.disableFff !== false,
    disableSubagents: () => currentConfig.engines.opencode?.disableSubagents !== false,
    accounts: opencodeAccountsReaderFor(() => currentConfig),
    // The MCP set a turn of this session would get, so a server the terminal
    // starts is the one the next turn reuses rather than replaces.
    resolveMcp: (sessionId) => {
      const session = getSession(sessionId);
      if (!session) return undefined;
      const employee = session.employee ? orgRegistry(currentConfig).get(session.employee) : undefined;
      return resolveSessionEngineMcp({ config: currentConfig, session, employee, engine: "opencode" }).resolvedMcp;
    },
  });
  opencodeViewPids = () => opencodeInteractiveEngine.livePids();
  logger.info(`Engines initialized: claude (interactive PTY), codex (headless + interactive PTY), antigravity (headless + interactive PTY), grok (headless + interactive PTY), hermes (headless + interactive PTY), pi, opencode (${opencodeMode(config.engines.opencode)} mode), musecode (headless MSP + interactive PTY)`);

  const codexEngine = new CodexEngine();
  const grokEngine = new GrokEngine();
  const hermesEngine = new HermesAcpEngine();
  const { work: musecodeEngine, pty: musecodeInteractiveEngine } = createMusecodeEnginePair({ getConfig: () => currentConfig, createLifecycle: createPtyLifecycle, refreshPids: refreshPtyPids, engineOptions: {
    ...musecodeEngineOptions,
    // Muse is the fourth engine that can relocate a turn over SSH: the same two live readers.
    remote: () => currentConfig.remote,
    gatewayPort: () => port,
  } });
  const engines = new Map<string, Engine>();
  // Claude WORK TURNS (chat, employees, cron, child sessions) run on the
  // interactive PTY engine → cc_entrypoint=cli, covered by the Max subscription
  // (per-content-block streaming via transcript tail).
  engines.set("claude", interactiveClaudeEngine);
  // A turn waiting behind one typed in the terminal must be visibly waiting.
  interactiveClaudeEngine.onTerminalWait((sessionId, waiting) => emit("session:terminal-wait", { sessionId, waiting }));
  logger.info("Claude work turns: INTERACTIVE PTY (cc_entrypoint=cli, Max-subsidized)");
  engines.set("codex", codexEngine);
  engines.set("antigravity", antigravityEngine);
  engines.set("grok", grokEngine);
  engines.set("hermes", hermesEngine);
  engines.set("pi", piEngine);
  engines.set("opencode", opencodeEngine);
  engines.set("musecode", musecodeEngine);

  // PTY-capable engines, keyed by engine name — the /ws/pty handler routes by
  // session.engine so the xterm view attaches to the right engine.
  const ptyViewEngines: Record<PtyViewEngineName, Engine & PtyViewEngine> = {
    claude: interactiveClaudeEngine,
    codex: codexInteractiveEngine,
    antigravity: antigravityInteractiveEngine,
    grok: grokInteractiveEngine,
    hermes: hermesInteractiveEngine,
    opencode: opencodeInteractiveEngine,
    musecode: musecodeInteractiveEngine,
  };

  const terminalEngine = createShellTerminalEngine({ getConfig: () => currentConfig, getSession, employees: (c) => orgRegistry(c).values() });

  // Build employee registry
  let employeeRegistry = orgRegistry(config);
  logger.info(`Loaded ${employeeRegistry.size} agent(s) from org directory`);
  const browserOff = browserOffNotice(config.mcp, employeeRegistry.values());
  if (browserOff) logger.warn(browserOff);
  const sessionManager = new SessionManager(config, engines, bootId);

  // Start connectors — one normalized list covers both config forms.
  const connectorMap = new Map<string, Connector>();

  /**
   * Create one connector, wire its message routing, and register it. Registration
   * happens before start so shutdown can clean up even while a handshake is in
   * flight. Returns the start() promise so each caller picks its own wait policy.
   */
  const initConnector = (instance: NormalizedConnector): Promise<void> => {
    const connector = createConnector(instance);
    connector.onMessage((msg) => {
      const emp = instance.employee ? employeeRegistry.get(instance.employee) : undefined;
      routeConnectorMessage(sessionManager, msg, connector, emp).catch((err) => {
        reportRegistryFault(err, `connector ${instance.id}`);
        logger.error(`${instance.id} route error: ${err instanceof Error ? err.message : err}`);
      });
    });
    connectorMap.set(instance.id, connector);
    return connector.start();
  };

  const describeConnector = (instance: NormalizedConnector): string =>
    `connector "${instance.id}" (type: ${instance.type}, employee: ${instance.employee || "default"})`;

  // Session context reads connector ids off this map, so publish it before the
  // first connector can deliver a message.
  sessionManager.setConnectorProvider(() => connectorMap);

  startConnectorInstances(connectorInstancesFromConfig(config), initConnector, describeConnector);

  /** Stop every running connector and restart from fresh config (POST /api/connectors/reload). */
  async function reloadConnectorInstances(): Promise<{ started: string[]; stopped: string[]; errors: string[] }> {
    return reloadConnectorRegistry({
      connectorMap,
      loadInstances: () => connectorInstancesFromConfig(loadConfig()),
      initConnector,
      describeConnector,
    });
  }

  // Mutable config reference for hot-reload
  let currentConfig = config;
  setWorkGrantsSwitch(() => workGrantsOn(currentConfig));
  let dropOpenSockets = (): void => {};

  const startTime = Date.now();
  const wsClients = new Set<import("ws").WebSocket>();
  // Board members' sockets hear the same broadcast through their own filter; assigned once accounts exist.
  let publishToMembers: (event: string, payload: unknown) => void = () => {};
  // Who is behind each operator socket, so a frame carrying a private board reaches only those on it.
  const socketReaders = new WeakMap<import("ws").WebSocket, ReturnType<typeof socketReader>>();
  // What each socket was opened with, for what is asked of the sign-in behind it on every frame (memory/live.ts).
  const socketHeaders = new WeakMap<import("ws").WebSocket, import("node:http").IncomingHttpHeaders>();
  const sendToSocket = (client: import("ws").WebSocket, message: string): void => {
    if (client.readyState !== 1) return;
    try {
      client.send(message);
    } catch (err) {
      logger.warn(`WebSocket send failed, removing dead client: ${err instanceof Error ? err.message : err}`);
      wsClients.delete(client);
    }
  };
  const sendToSockets = (messageFor: (client: import("ws").WebSocket) => string | null): void => {
    for (const client of wsClients) {
      const message = messageFor(client);
      if (message !== null) sendToSocket(client, message);
    }
  };
  const sendToOperatorSockets = (messageFor: ReturnType<typeof operatorMessages>): void =>
    sendToSockets((client) => messageFor(socketReaders.get(client)));
  const broadcast: GatewayEmit = (event, payload): void => {
    publishToMembers(event, payload);
    const memory = memoryMessages(initDb, HUNDREDFOLD_HOME, event, payload);
    if (memory) sendToSockets((client) => memory(socketHeaders.get(client)));
    else sendToOperatorSockets(operatorMessages(initDb, event, payload));
  };
  // Voice mode (specs/009-voice-mode): null, and nothing below changes, unless `voice.enabled` at boot.
  const voice = createVoiceRuntime({
    getConfig: () => currentConfig,
    getContext: () => apiContext,
    operatorAuthenticated: (req) =>
      verifyGatewayAuth(req.headers, gatewayAuthToken, HUNDREDFOLD_HOME) || (!authRequiredNow() && isSameOriginBrowserRequest(req, currentConfig, { upgradeHandshake: true })),
    readerOf: (req) => readerOfUpgrade(req),
    behindOf: (req) => () => behindRequest(requestPerson(req, HUNDREDFOLD_HOME, accounts, gatewayAuthToken)),
  });
  const emit = voice ? voice.wrapEmit(broadcast) : broadcast;
  sessionManager.setGatewayEmitter(emit);
  // In-process Todo writes (cron mints, session-lifecycle reconciles)
  // reach the dashboard through the same company:changed lane the routes use.
  setTodoLiveEmitter((event) => emit("company:changed", event));
  setMemoryEmitter((change) => emit("company:changed", change));
  // A child's reply held while it waited on its own background work goes out
  // once its Todo leaves execution, even if a task it launched never ends.
  // The listener is a single slot: a second user takes `addTodoStatusChangeListener` instead.
  setTodoStatusChangeListener(reviewHeldInterimRepliesOnTodoStatusChange);

  const backgroundRefreshes = startBackgroundRefreshes(() => currentConfig, emit, opencodeSupport.prepare());

  // Synchronously re-scan org/ into the in-memory registry. Shared by the API
  // employee-update handler (immediate refresh, no watcher lag) and the chokidar
  // onOrgChange watcher.
  const reloadOrg = () => {
    employeeRegistry = refreshOrg(currentConfig).registry;
    logger.info(`Org directory changed, reloaded ${employeeRegistry.size} agent(s)`);
    // GRS-017e-fix (finding 1): an employee YAML gaining/losing `hundredfoldMcp: true`
    // changes whether the hundredfold-attachment smoke gate must be armed — re-arm on
    // every org reload. Fail-closed while the probe is in flight (finding 2),
    // so fire-and-forget cannot widen attachment through a stale verdict.
    void armHundredfoldAttachGate(currentConfig.mcp, { gatewayUrl: attachProbeGatewayUrl(), log: logger, employees: employeeRegistry.values(), notify: notifyMcpAttach }).catch(() => {});
    // Keep warm PTYs alive on org reload. Native CLI schedulers can sleep inside
    // an otherwise idle PTY for days; recycling "idle" PTYs here would silently
    // delete those loops. New sessions and cold respawns pick up the fresh org.
    emit("org:changed", {});
  };

  // Runtime activity after the foreground turn has settled (in-memory only).
  // Native CLI schedulers such as /loop wake inside the PTY without entering
  // Hundredfold's queue; engines can expose onRuntimeActivity so the UI stops showing
  // those sessions as transport-idle while the native work is awake.
  const backgroundActivity = runtimeActivity;
  // A retry against a standing usage limit is reported as waiting until it shows output; nothing is
  // written to the session row when that changes, so clients are told here.
  onLimitProbeChange((sessionId) => emit("session:updated", { sessionId }));
  const handleRuntimeActivity = createRuntimeActivityHandler({
    activity: backgroundActivity,
    getSession,
    transportState: (session) => sessionManager.getQueue().getTransportState(session.sessionKey || session.sourceRef, session.status),
    setLastActivity: (sessionId, iso) => updateSession(sessionId, { lastActivity: iso }),
    emit,
  });
  for (const engine of new Set(Object.values(ptyViewEngines))) {
    // After the map is current: a held child reply goes out once the tasks it
    // waited on are over and no newer reply supersedes it.
    (engine as RuntimeActivitySource).onRuntimeActivity?.((sessionId, info) => {
      handleRuntimeActivity(sessionId, info);
      reviewHeldInterimReply(sessionId);
    });
  }

  // A claude session whose process ended under background tasks (idle eviction,
  // a respawn, a crash) is never re-invoked by them: ask it to carry on. Not
  // while shutting down, when the restart record nudges what the shutdown kills.
  let shuttingDown = false;
  interactiveClaudeEngine.onLostBackgroundTasks((sessionId, tasks, cause) => {
    if (!shuttingDown) handleLostBackgroundTasks(sessionId, tasks, cause);
  });

  // A session handed back to its own target leaves the stand-in's process behind: release it as a move.
  releaseEngineOnMove(engines);

  // Unsolicited-Stop consumer: a Stop hook nobody claims within the registry's
  // grace delay means a PTY-native turn (typed straight into the CLI/xterm
  // view — no run() in flight), a Stop past the late-recovery window, or Claude
  // Code re-invoking the model after a background subagent finished. Persist
  // that turn into the messages DB from the transcript tail so chat mode sees
  // it, and wake the parent if the session has one — for a delegated child the
  // continuation is usually the reply the parent is waiting for.
  hookRegistry.setUnclaimedHookHandler(createUnclaimedStopSync(emit, { resolveEmployee: (slug) => employeeRegistry.get(slug) }));

  // User accounts and board members; a member exists only where gateway auth is required.
  const accounts = createAccountsRuntime({
    getDb: initDb,
    home: HUNDREDFOLD_HOME,
    authRequired: () => shouldRequireGatewayAuth(currentConfig),
    gatewayAuthToken,
    proxyTrust: () => currentConfig.gateway,
    // The same rule as the departments API, so a board is whatever that API calls a department.
    knownDepartment: (slug) => isKnownDepartmentSlug(slug, apiContext),
  });
  publishToMembers = (event, payload) => accounts.memberSockets.publish(event, payload);
  // An owner listens on an operator socket, which the accounts runtime does not hold: it tells members' sockets alone.
  const stopOwnerAccess = tellOwnersOfAccess(() => wsClients, (client) => socketReaders.get(client), sendToSocket);
  const stopNoteAccounts = watchNotesOfAccounts({
    home: HUNDREDFOLD_HOME, emit, notes: () => apiContext.humanNotes,
    sockets: () => wsClients, readerOf: (client) => socketReaders.get(client), send: sendToSocket,
  });

  // API context
  const apiContext: ApiContext = {
    accounts,
    config: currentConfig,
    sessionManager,
    startTime,
    gatewayBootId: bootId,
    runtimePort: config.gateway.port || 7777,
    getConfig: () => currentConfig,
    emit,
    voiceRunning: () => voice !== null,
    endVoiceCall: (sessionId) => voice?.hub.endCall(sessionId) ?? "no-call",
    connectors: connectorMap,
    reloadConnectorInstances,
    hookRegistry,
    hookSecret: gatewayInfo.secret,
    interactiveClaudeEngine,
    ptyViewEngines,
    terminalEngine,
    reloadOrg,
    backgroundActivity,
    gatewayAuthToken,
  };
  // People's notes: one deleted for 30 days is purged (notes/human/purge.ts). Of their files (notes/human/files.ts), an
  // upload that never got into a note goes after a day, as a purged note's do.
  const sweepNotes = (): void => {
    try {
      const db = initDb();
      for (const { id, had } of purgeExpiredNotes({ db, home: HUNDREDFOLD_HOME, notes: apiContext.humanNotes })) {
        tellNoteChanged(emit, id, "purged", had);
      }
      sweepNoteFiles(db, HUNDREDFOLD_HOME);
      sweepReads(db);
    } catch (error) {
      logger.warn(`Could not clear out people's notes: ${String(error)}`);
    }
  };
  // Nothing can be asked of the gateway yet, so no copy of a note is being made now.
  dropUnfinishedCopies(initDb(), HUNDREDFOLD_HOME);
  sweepNotes();
  const noteSweepTimer = setInterval(sweepNotes, 60 * 60 * 1000);
  noteSweepTimer.unref();
  // The board walk: below apiContext because a start goes through the same
  // Dispatcher spawn the dispatch route uses, which reads it. Seeding first
  // gives a fresh install its rules file and its cron job, and retires an old
  // idleCapacity block; it runs before the cron scheduler loads jobs.json.
  const seedLine = describeSeed(seedBoardWalk());
  if (seedLine) logger.info(seedLine);
  const boardWalk = startBoardWalk({
    getConfig: () => currentConfig,
    context: apiContext,
    holdingCapacity: (sessions) => sessionsHoldingEngineCapacity(sessions, apiContext),
    emitProjectionEvent: (id, action) => emitTodoProjectionEvent(apiContext, id, action),
    stopTurn: (sessionKey) => {
      const session = getSessionBySessionKey(sessionKey);
      if (session) interruptSessionTurn(apiContext, session, "Interrupted: board walk turn timed out", "Board walk turn timed out");
    },
  });
  apiContext.boardWalk = boardWalk;
  apiContext.workGrants = startWorkGrants({
    db: initDb(), config: () => currentConfig, employees: () => employeeRegistry.values(), emit,
    holdingCapacity: (sessions) => sessionsHoldingEngineCapacity(sessions, apiContext),
  });
  // The walk's schedule is the `board-walk` cron job: the cron scheduler, below,
  // fires this handler, as do the cron run-now controls.
  // Left registered through shutdown: the scheduler is stopped later, and a fire
  // landing in between must still find the walk, not record a failed run.
  setCronActionHandler("board-walk", boardWalkCronHandler(boardWalk));
  // Comment routing wakes a mentioned employee; like the walk, it starts
  // sessions through apiContext.
  const stopCommentRouting = installTodoCommentRouting(apiContext);
  // The file of a person's own employee is written by that person's route and no other writer (call C81).
  installPersonalEmployeeGuard();
  installBoardHooks(apiContext);
  // Decisions: the card is put in the asker's chat through the same broadcast; an answer for a Todo's owner (its asker gone)
  // starts or wakes a session through apiContext, and one whose wake was cut short by a stop is delivered now.
  setDecisionCardEmitter(emit);
  setDecisionContextProvider(() => apiContext);
  try {
    const redelivered = redeliverPendingOwnerAnswers(apiContext);
    if (redelivered > 0) logger.info(`Delivered ${redelivered} decision answer(s) recorded before the last stop`);
  } catch (error) {
    logger.warn(`Could not deliver pending decision answers at boot: ${error instanceof Error ? error.message : String(error)}`);
  }

  // Re-read config.yaml into memory. Used by both the file-watcher (debounced)
  // and by API handlers that write config.yaml and need getConfig() to reflect
  // the change immediately (e.g. onboarding / PUT /api/config).
  // Apply the configurable lateral-send hop cap to the guards singleton. The
  // guard clamps out-of-range values, so config can widen/narrow the bound but
  // never disable the runaway-loop protection.
  const applyLateralHopConfig = (cfg: typeof config): void => {
    sessionCommGuards.setMaxHops(cfg.sessions?.lateralMaxHops ?? LATERAL_MAX_HOPS);
  };
  applyLateralHopConfig(currentConfig);
  warnAboutMemoryProblems(currentConfig);

  const reloadConfig = (): void => {
    try {
      const previousConfig = currentConfig;
      currentConfig = loadConfig();
      noticeFileTexts({ hooks: currentConfig.hooks });
      warnAboutMemoryProblems(currentConfig);
      resetCreditsOnGroupChange(previousConfig, currentConfig);
      followSkillSwitches(previousConfig, currentConfig);
      void apiContext.workGrants?.configChanged();
      apiContext.config = currentConfig;
      accounts.onConfigReload(); // closes member sockets (4401) if auth is no longer required
      if (signInTurnedOn(previousConfig, currentConfig)) dropOpenSockets();
      sessionManager.setConfig(currentConfig);
      applyLateralHopConfig(currentConfig);
      invalidateModelRegistry(); // rebuild the model/capability registry from the new config
      backgroundRefreshes.refreshModels(opencodeSupport.prepare()); // engine bins/auth may have changed
      // GRS-017e: re-arm (or disarm) the hundredfold-attachment smoke gate for the new
      // config, so the operator's one-line `mcp.gateway.enabled: true` flip in
      // config.yaml gets its authed smoke check without a gateway restart.
      // Fire-and-forget is SAFE (GRS-017e-fix, codex finding 2): armHundredfoldAttachGate
      // replaces any stale verdict with a denying probe-in-flight state before
      // its first await, so the reload window fails closed, never stale-open.
      // Employees threaded so a hundredfoldMcp pilot arms the gate too (finding 1).
      void armHundredfoldAttachGate(currentConfig.mcp, { gatewayUrl: attachProbeGatewayUrl(), log: logger, employees: employeeRegistry.values(), notify: notifyMcpAttach }).catch(() => {})
        // The instance's time zone says when a whole day begins. Only now: a dispatch that comes due while the probe is in flight waits for it.
        .finally(notifyDispatchScheduleChanged);
      // Accepted callback queue intents survive a temporarily unavailable
      // engine. Re-evaluate them whenever configuration/model availability is
      // refreshed so recovery does not require another restart or callback.
      resumePendingWebQueueItems(apiContext);
      logger.info("Config reloaded successfully");
      emit("config:reloaded", {});
    } catch (err) {
      logger.error(`Failed to reload config: ${err instanceof Error ? err.message : err}`);
    }
  };
  apiContext.reloadConfig = reloadConfig;

  // Unstick sessions whose completion event was lost (status:"running", no live turn): a 15s sweep, settling through the one completion path.
  // A turn the in-process queue still holds for the session is parked, not lost: skip it however stale the heartbeat.
  const stopStatusReconciler = startStatusReconciler({
    engines,
    surfaceFor: (id) => webTurnSurface(id, apiContext),
    hasQueuedTurn: (id) => listPendingQueueItemIdsForSession(id).some((itemId) => sessionManager.getQueue().hasInFlightItem(itemId)),
  });
  const stopSessionSchedulers = startSessionSchedulers();
  // A done top-level Todo's session tree is archived, now or once each busy session settles.
  const stopTodoDoneArchive = startTodoDoneArchive(todoArchiveEnv(emit, sessionManager.getQueue()), () => currentConfig.sessions?.archiveOnDone !== false);

  // Todos ledger truth-keeping: derive status from linked-session evidence so a mid-process settle lands without a boot (GRS-021a), and resume a Todo parked on a provider window that has since reopened.
  const stopWorkItemReconciler = startWorkItemReconciler();
  // The Todo sweeps' scheduled-dispatch ticker can make its first pass before listen has finished (listen retries for up to
  // 15s while a replaced daemon exits), and so before the boot arm below: tell the attach gate that arm is still to come.
  holdForBootAttachArm();
  const stopTodoSweeps = startTodoSweeps(apiContext);
  // Calendars stay placed with no session: on every change, and on a sweep for what only time changes.
  const calendarNotices = (apiContext.calendarNotices = new CalendarNotices({
    config: () => apiContext.getConfig(), emit: (payload) => apiContext.emit("company:changed", payload), notify: notifyOperatorChannel,
    hasChannel: () => operatorHears(apiContext.getConfig(), "calendar"),
    reaches: (owner) => accounts.memberSockets.reaches(memberIdOf(owner) ?? "") || [...wsClients].some((client) => client.readyState === 1 && isReadBy(socketReaders.get(client), owner)),
  }));
  accounts.memberSockets.onJoined(() => calendarNotices.plan());
  const calendarRepair = (apiContext.calendarRepair = new CalendarRepair({ config: () => apiContext.getConfig(), onSweep: () => calendarNotices.plan() }));
  calendarRepair.start();
  const stopOperatorAccount = startOperatorAccountSync({
    db: () => initDb(), config: () => apiContext.getConfig(),
    repair: { repair: (owner) => void calendarRepair.run(owner), request: (owner) => calendarRepair.request(owner) },
  });
  const calendarRuns = calendarRunsOf(apiContext, (todoId) => emitTodoProjectionEvent(apiContext, todoId, "metadata-updated"));
  calendarRuns.start();
  setCronActionHandler("calendar", calendarCronHandler(calendarRuns));
  // Nothing about cron changes while the calendar is off.
  if (calendarOn(currentConfig)) turnCalendarJobOn(false);
  const googleSync = calendarServices(apiContext).googleSync();
  followGoogle(calendarRuns, googleSync);
  calendarNotices.start();
  const stopCalendarHooks = installCalendarHooks(apiContext, googleSync);
  const stopCalendarRealtime = startCalendarRealtime(emit, () => calendarOn(apiContext.getConfig()), googleSync, calendarRuns);
  googleSync.start();

  removeRetiredExperimentCheckInJobs();
  const cronJobs = loadJobs();
  noticeFileTexts({ jobs: cronJobs, hooks: currentConfig.hooks });
  startScheduler(cronJobs, { sessionManager, getConfig: () => currentConfig, connectors: connectorMap, emit });
  logger.info(`Loaded ${cronJobs.length} cron job(s)`);

  // Resolve web UI directory — bundled into dist/web/ by postbuild script
  // At runtime __dirname is dist/src/gateway/, so ../../web resolves to dist/web/
  const webDir = path.resolve(__dirname, "..", "..", "web");

  // Create HTTP server
  const authRequiredNow = (): boolean => shouldRequireGatewayAuth(currentConfig);
  /** Who an operator socket reads as: an upgrade that reaches here passed the gate when auth is on. */
  const readerOfUpgrade = (req: http.IncomingMessage) => {
    const identified = req.headers[TOOL_CALL_HEADER] !== undefined || req.headers[CALLER_SESSION_HEADER] !== undefined;
    const trusted = !identified && (authRequiredNow() || verifyGatewayAuth(req.headers, gatewayAuthToken, HUNDREDFOLD_HOME)
      || isSameOriginBrowserRequest(req, currentConfig, { upgradeHandshake: true }));
    return socketReader(initDb, trusted, requestPerson(req, HUNDREDFOLD_HOME, accounts, gatewayAuthToken));
  };

  const server = http.createServer(createGatewayRequestHandler({
    authRequired: authRequiredNow,
    gatewayAuthToken,
    home: HUNDREDFOLD_HOME,
    apiContext,
    webDir,
    accounts,
  }));

  // Node's parser rejects some malformed authorities before the request
  // handler can validate them. Keep that boundary deterministic and never
  // reflect or log raw Host/private input from the parser error.
  server.on("clientError", (_error, socket) => {
    if (!socket.writable) return;
    const body = JSON.stringify({ error: "Invalid request authority" });
    socket.end(
      "HTTP/1.1 400 Bad Request\r\n"
      + "Connection: close\r\n"
      + "Content-Type: application/json\r\n"
      + `Content-Length: ${Buffer.byteLength(body)}\r\n`
      + "\r\n"
      + body,
    );
  });

  // WebSocket server
  const wss = new WebSocketServer({ noServer: true });
  // Dedicated WS server for per-session PTY streams (/ws/pty/:sessionId) — kept
  // separate from the global broadcast `wss` so its connections aren't added to
  // the broadcast client set.
  const ptyWss = new WebSocketServer({ noServer: true });
  // An operator's upgrade as `readerOfUpgrade` trusts it: past the auth gate, with the token, or from our own page.
  const appShared = createAppSharedChannel((req) =>
    authRequiredNow() || verifyGatewayAuth(req.headers, gatewayAuthToken, HUNDREDFOLD_HOME) || isSameOriginBrowserRequest(req, currentConfig, { upgradeHandshake: true }));
  // Board members' sockets: tied to their sessions, outside the general broadcast.
  const memberWss = new WebSocketServer({ noServer: true });
  const stopMemberSocketSweep = startMemberSocketSweep(accounts);
  // A person's note, live, for the operator's side and a board member's alike (notes/human/socket.ts).
  const noteSockets = createNoteSockets({
    db: initDb, home: HUNDREDFOLD_HOME, gatewayAuthToken, accounts, signInRequired: authRequiredNow,
    sameOriginBrowser: (req) => isSameOriginBrowserRequest(req, currentConfig, { upgradeHandshake: true }),
    notes: () => liveNotesOf(apiContext), notesEnabled: () => notesOn(currentConfig),
    operatorName: () => currentConfig.portal?.operatorName ?? "Operator",
  });
  dropOpenSockets = () => dropSockets([wss, ptyWss, appShared.wss, noteSockets.wss, ...(voice ? [voice.wss] : [])]);

  // Protocol-level ping/pong sweep across both WS servers. Terminates half-open
  // (dead but readyState===OPEN) sockets; terminating a PTY socket fires its
  // close handler -> onDisconnect -> viewerCount decrement, fixing the leak.
  const stopWsHeartbeat = startWsHeartbeat([wss, ptyWss, appShared.wss, memberWss, noteSockets.wss, ...(voice ? [voice.wss] : [])], {
    onSweep: (r) => { if (r.terminated > 0) logger.info(`WS heartbeat reaped ${r.terminated} dead socket(s)`); },
  });

  wss.on("connection", (ws, req) => {
    socketReaders.set(ws, readerOfUpgrade(req));
    socketHeaders.set(ws, req.headers);
    wsClients.add(ws);
    calendarNotices.plan();
    trackHeartbeat(ws);
    logger.info(`WebSocket client connected (${wsClients.size} total)`);

    // App-level ping echo: the browser client cannot observe protocol-level
    // pongs from JS, so it sends an app `ping` and watches for this `pong` to
    // confirm server liveness during idle.
    ws.on("message", (raw) => {
      try {
        const m = JSON.parse(raw.toString());
        if (m?.event === "ping" && ws.readyState === 1) {
          ws.send(JSON.stringify({ event: "pong", payload: {} }));
        }
      } catch {
        // ignore non-JSON / unknown frames
      }
    });

    ws.on("close", () => {
      wsClients.delete(ws);
      logger.info(`WebSocket client disconnected (${wsClients.size} total)`);
    });

    ws.on("error", (err) => {
      logger.error(`WebSocket error: ${err.message}`);
      wsClients.delete(ws);
    });
  });

  server.on("upgrade", (req, socket, head) => {
    const reqUrl = req.url || "";
    const pathname = reqUrl.split("?")[0];
    if (rejectUnverifiedIdentifiedUpgradeCaller(req, socket)) return;
    // A member is default-deny here as in the request handler: `/ws`, and `/ws/voice/:id` on a session they may message (none today), resolved before the operator gate.
    if (routeMemberUpgrade(req, socket, head, { accounts, memberWss, noteSockets, ...(voice ? { voice } : {}) })) return;
    if (authRequiredNow() && authRequiredForRequest("GET", pathname)) {
      const auth = authenticateGatewayRequest(req, gatewayAuthToken, HUNDREDFOLD_HOME);
      if (!auth.ok) {
        socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
    }
    // The broadcast carries session activity: a browser must be on our own origin.
    if (reqUrl === "/ws") {
      if (rejectCrossOriginUpgrade(req, socket)) return;
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit("connection", ws, req);
      });
      return;
    }
    // It says for itself who may have the note, and why not, to a page of our own origin.
    const noteId = noteSocketId(reqUrl);
    if (noteId !== undefined) {
      if (!rejectCrossOriginUpgrade(req, socket)) noteSockets.upgrade(req, socket, head, noteId);
      return;
    }
    // An app's shared data, live. It reaches here having passed the same gate `/ws` did above, and takes the same
    // origin check.
    const appSharedId = matchAppSharedPath(pathname);
    if (appSharedId) {
      if (rejectCrossOriginUpgrade(req, socket)) return;
      appShared.handleUpgrade(req, socket, head, appSharedId, admissionCheck(authRequiredNow));
      return;
    }
    // FR-078: neither socket below streams a session to someone who may not read it.
    if (hidesSessionSocket(reqUrl, readerOfUpgrade(req))) { socket.destroy(); return; }
    // A spoken conversation with one session (voice mode); not reached when voice is off.
    if (voice?.handleUpgrade(req, socket, head)) return;
    // Dedicated per-session PTY channel for the live xterm CLI view.
    const ptyMatch = reqUrl.split("?")[0].match(/^\/ws\/pty\/([^/]+)$/);
    if (ptyMatch) {
      // A browser WebSocket cannot send an Authorization header and has no auth
      // cookie on a loopback gateway, so verifyGatewayAuth alone rejected the
      // operator's own CLI view (empty terminal). Trust a same-origin browser
      // upgrade as operator when gateway auth isn't required — mirroring the
      // same-origin fetch trust for HTTP writes — while auth-required gateways
      // and header-bearing tool callers stay gated exactly as before. A browser must
      // be on the gateway's own origin for every session, agent or terminal.
      if (rejectPtyUpgrade(req, socket, {
        operatorAuthenticated:
          verifyGatewayAuth(req.headers, gatewayAuthToken, HUNDREDFOLD_HOME)
          || (!authRequiredNow() && isSameOriginBrowserRequest(req, currentConfig, { upgradeHandshake: true })),
      })) return;
      let sessionId: string;
      try {
        sessionId = decodeURIComponent(ptyMatch[1]);
      } catch {
        socket.destroy();
        return;
      }
      const ptySession = getSession(sessionId);
      // Route to the session's OWN engine. Do NOT fall back to claude: codex has no
      // PTY view, and attaching the claude TUI to a codex session showed the wrong
      // engine. No view engine for this engine → refuse the upgrade (FE hides the
      // CLI toggle for codex so this only catches stragglers).
      const ptyEngine = !ptySession ? undefined
        : isTerminalSession(ptySession) ? terminalEngine
        : ptyViewEngines[ptySession.engine as PtyViewEngineName];
      if (!ptyEngine) { socket.destroy(); return; }
      ptyWss.handleUpgrade(req, socket, head, (ws) => {
        trackHeartbeat(ws);
        try {
          attachPtyWebSocket(ws, sessionId, ptyEngine, {
            getConfig: () => currentConfig, reader: readerOfUpgrade(req),
            behind: () => behindRequest(requestPerson(req, HUNDREDFOLD_HOME, accounts, gatewayAuthToken)),
          });
        } catch (err) {
          logger.warn(`PTY websocket attach failed for ${sessionId}: ${err instanceof Error ? err.message : err}`);
          ws.close();
        }
      });
      return;
    }
    socket.destroy();
  });


  // Sync skill symlinks to .claude/skills/ and .agents/skills/
  syncSkillSymlinks();

  // Dictation (the Notes mic, Telegram voice notes) runs on voice mode's speech-to-text provider.
  setDictationConfig(() => currentConfig);

  // Start file watchers
  startWatchers(gatewayWatchCallbacks({ reloadConfig, reloadOrg, emit }));

  startApps(apiContext, () => currentConfig);

  // Start listening (port/host resolved earlier at boot). During `hundredfold restart`
  // the replacement daemon can race the old process' graceful shutdown; retry
  // EADDRINUSE briefly instead of exiting and leaving the gateway stopped.
  await new Promise<void>((resolve, reject) => {
    const startedAt = Date.now();
    const retryForMs = 15_000;
    const retryDelayMs = 250;
    const listen = () => {
      const onError = (err: NodeJS.ErrnoException) => {
        server.off("listening", onListening);
        if (err.code === "EADDRINUSE" && Date.now() - startedAt < retryForMs) {
          setTimeout(listen, retryDelayMs).unref?.();
          return;
        }
        if (err.code === "EADDRINUSE") {
          const msg = `Port ${port} is already in use.`;
          logger.error(msg);
          console.error(`\nError: ${msg}`);
          console.error(`\nTry: hundredfold start -p ${port + 1}`);
          console.error(`Or update the port in config.yaml\n`);
          process.exit(1);
        }
        reject(err);
      };
      const onListening = () => {
        server.off("error", onError);
        logger.info(`${gatewayName} gateway listening on http://${host}:${port} (boot ${bootId})`);
        resolve();
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(port, host);
    };
    listen();
  });
  // From here on a blocked event loop leaves callers waiting; the boot before it blocks by design.
  const stopLoopWatch = watchEventLoop();

  // Deferred non-critical startup work (perf: the gateway is now accepting
  // requests). The work-item startup reconcile is best-effort, idempotent, and
  // already covered by the 20s periodic reconciler — so it runs on a setImmediate
  // tick after listen() rather than blocking boot. Everything genuinely
  // order-critical stayed pre-listen by design:
  //   • recoverStaleSessions / getInterruptedSessions — must stamp dead sessions
  //     `interrupted` BEFORE we serve /api/status|/api/sessions, or we'd report
  //     previous-process sessions as still "running".
  setImmediate(() => {
    // Drop any mid-turn streaming blocks stranded by a restart — their turn's final
    // message was never written, so the partials have nothing to consolidate into.
    // This index-backed maintenance is safe to run after readiness and should never
    // delay the first health check on a large historical message table.
    const sweptPartials = clearAllPartialMessages();
    if (sweptPartials > 0) {
      logger.info(`Swept ${sweptPartials} stranded mid-turn partial message(s) from previous run`);
    }
    reconcileWorkItemsOnStartup();
  });
  // A settled child wakes its parent's owner; the startup pass delivers through
  // this server, so it starts only now that it accepts requests.
  const stopTodoTreeWake = startTodoTreeWake(apiContext);
  // An executing Todo with nothing running is nudged, then escalated upward.
  const stopTodoQuietWatch = startTodoQuietWatch(apiContext);
  const stopMemorySweep = startMemorySweep(() => memoryOn(currentConfig));
  // The memory backend and its indexer, which follow the config as it is reloaded.
  const memoryRuntime = startMemoryRuntime({ getConfig: () => currentConfig });
  // An agent-to-agent message that sits undelivered is dispatched again, or its sender is told.
  const stopLateralSendWatch = startLateralSendWatch(apiContext);
  // FTS migration installs guarded triggers synchronously, but historical row
  // seeding is a yielded, resumable maintenance job. Start it only after the HTTP
  // server accepts requests so first-upgrade history never delays readiness.
  void scheduleFtsBackfill();

  // GRS-017e: arm the hundredfold-attachment authed smoke gate. Runs right after
  // listen (the probe is one loopback GET against this very server, using the
  // bearer read from the 0600 gateway.json — the child's clean-env channel,
  // GRS-018 §3b) and is AWAITED so no session can resolve MCP before the gate
  // reflects reality. Employees threaded (GRS-017e-fix, finding 1) so a
  // `hundredfoldMcp: true` pilot arms the probe even with the master switch absent.
  // When NO attach path exists (globally off, no pilot — the shipped default),
  // this resets the gate and makes ZERO calls — the default path stays
  // byte-identical to today. A failed probe logs loudly and every attach
  // decision degrades to no-attach, with the probe retried in the background, until one passes (a config/org reload also re-checks); the
  // decision side ALSO fails closed on an unarmed gate, so nothing attaches
  // before this line runs.
  await armHundredfoldAttachGate(currentConfig.mcp, { gatewayUrl: attachProbeGatewayUrl(), log: logger, employees: employeeRegistry.values(), notify: notifyMcpAttach });

  const restartNotices = acknowledgeRestartRequesters(restartRecordGateway);
  if (restartNotices > 0) logger.info(`Persisted gateway restart notice in ${restartNotices} requesting session(s)`);

  // Replay any pending web queue items (e.g. gateway restart mid-run) only after
  // the hundredfold MCP attach gate is armed. Recovered Codex first turns need the same
  // resolved builtin-hundredfold server as normal web/connector turns so their rollout
  // is written under the per-session CODEX_HOME that later resumes will use.
  resumePendingWebQueueItems(apiContext);

  // Pending callback receipts must recover before orphan completion guards are
  // inspected. Otherwise a durable-but-unaccepted child nudge can race a
  // contradictory parent recovery message. The combined recovery owns both
  // ordering and top-level isolation so boot cannot reject on one poison row.
  const callbackRecovery = await recoverSessionDeliveryStateOnStartup();
  if (callbackRecovery.pendingRecovered > 0) {
    logger.info(`Re-submitted ${callbackRecovery.pendingRecovered} pending callback delivery claim(s) after restart`);
  }
  if (callbackRecovery.orphanedRecovered > 0) {
    logger.warn(`Surfaced ${callbackRecovery.orphanedRecovered} orphaned delegation completion claim(s) after restart`);
  }

  // An app's side session that none of the steps above woke, and that the next one will not, has failed. Between them
  // because the marks the next step takes are what says which sessions it resumes.
  failAbandonedSideSessions();

  // Every session the previous process was mid-turn on is still sitting on a
  // half-finished turn. Nudge each one to carry on. Last of the recovery steps
  // on purpose: after the queue replay so a session already re-dispatched there
  // is not resumed twice, and after the delivery sweep above so the fresh claims
  // keep the stagger they were planned with instead of being flushed at once.
  resumeRestartInterruptedSessions(restartRecordGateway);

  // The replay and the nudge plan are done: from here a queue row counts toward a
  // Todo's in-flight evidence only while the live queue holds it (sessions/owed-turns.ts).
  // Before this the evidence reads the rows themselves, the turns the boot is about to start.
  registerLiveSessionQueue({
    holds: (itemId) => sessionManager.getQueue().hasInFlightItem(itemId),
    isPaused: (sessionKey) => sessionManager.getQueue().isPaused(sessionKey),
  });

  // Send-later messages: whatever fell due while the gateway was down fires now, late; a row a stopped gateway
  // left mid-send is failed, never sent again. After the recovery above, since the sends go through this server.
  const stopScheduledMessages = startScheduledMessageTicker({
    emit: (sessionId) => apiContext.emit("scheduled-messages:updated", { sessionId }),
    onTargetUnarchived: (sessionId) => apiContext.emit("session:updated", { sessionId }),
  });

  // Prevent macOS from sleeping while the gateway is running
  let caffeinate: ChildProcess | null = null;
  if (process.platform === "darwin") {
    caffeinate = spawn("caffeinate", ["-s"], {
      stdio: "ignore",
      detached: false,
    });
    caffeinate.unref();
    caffeinate.on("error", (err) => {
      logger.warn(`caffeinate failed to start: ${err.message}`);
      caffeinate = null;
    });
    logger.info("caffeinate started — macOS sleep prevention active");
  }

  // Return cleanup function
  return async () => {
    logger.info("Gateway cleanup starting...");
    shuttingDown = true;

    // Stop the periodic sweeps before we start marking sessions interrupted below — a mid-shutdown sweep must not race the teardown.
    registerLiveSessionQueue(undefined); stopStatusReconciler(); stopWorkItemReconciler(); stopTodoSweeps(); calendarRepair.stop(); stopOperatorAccount(); calendarNotices.stop(); stopCalendarHooks(); stopCalendarRealtime(); calendarRuns.stop(); googleSync.stop(); stopTodoTreeWake(); stopTodoQuietWatch(); stopMemorySweep(); void memoryRuntime.stop(); stopLateralSendWatch(); stopSessionSchedulers(); stopScheduledMessages(); stopTodoDoneArchive(); stopLoopWatch();
    clearInterval(noteSweepTimer);
    backgroundRefreshes.stop(); stopCommentRouting(); stopBoardHooks(); apiContext.workGrants?.stop();

    // Stop caffeinate
    if (caffeinate && caffeinate.exitCode === null) {
      caffeinate.kill();
      logger.info("caffeinate stopped");
    }

    // Mark all running sessions as "interrupted" before killing engine processes.
    // This preserves their engine_session_id so they can be resumed on next startup.
    interruptRunningSessionsForShutdown(restartRecordGateway, {
      backgroundWork: () => backgroundWorkAtShutdown(backgroundActivity),
    });

    // Terminate live engine subprocesses after marking sessions.
    interactiveClaudeEngine.killAll();
    codexEngine.killAll();
    codexInteractiveEngine.killAll();
    antigravityEngine.killAll();
    antigravityInteractiveEngine.killAll();
    grokEngine.killAll();
    grokInteractiveEngine.killAll();
    hermesEngine.killAll();
    hermesInteractiveEngine.killAll();
    piEngine.killAll();
    opencodeSupport.stop();
    opencodeEngine.killAll();
    opencodeInteractiveEngine.killAll();
    musecodeEngine.killAll();
    musecodeInteractiveEngine.killAll();
    void opencodeServers.stopAll();

    // A pi, opencode or Muse Code turn on a remote host is killed over a control
    // connection, not by the local signal. Give those a moment to land before
    // the rest of shutdown — bounded well inside the 5s force-exit, and the
    // connections are spawned to outlive this process, so running out of time
    // here only stops the wait, not the kill.
    await Promise.race([
      Promise.all([piEngine.pendingRemoteKills(), opencodeEngine.pendingRemoteKills(), opencodeServers.pendingRemoteKills(), musecodeEngine.pendingRemoteKills()]),
      new Promise((resolve) => setTimeout(resolve, 2500).unref()),
    ]);

    // Dispose the PTY lifecycle manager.
    try {
      claudeLifecycle.dispose();
    } catch (err) {
      logger.warn(`Failed to dispose PTY lifecycle manager: ${err instanceof Error ? err.message : err}`);
    }

    // Dispose the hook registry so its periodic sweep timer is cleared. The
    // timer is .unref()'d so the process exits anyway in production, but
    // in-process shutdown (tests, future hot-reload) requires explicit cleanup.
    try {
      hookRegistry.dispose();
    } catch (err) {
      logger.warn(`Failed to dispose hook registry: ${err instanceof Error ? err.message : err}`);
    }

    // Remove the gateway connection info file.
    try {
      fs.rmSync(GATEWAY_INFO_FILE, { force: true });
    } catch (err) {
      logger.warn(`Failed to remove ${GATEWAY_INFO_FILE}: ${err instanceof Error ? err.message : err}`);
    }

    // Stop cron scheduler
    stopScheduler();

    // Stop connectors
    for (const connector of connectorMap.values()) {
      try {
        await connector.stop();
      } catch (err) {
        logger.error(`Failed to stop ${connector.name} connector: ${err instanceof Error ? err.message : err}`);
      }
    }

    // Stop watchers
    await stopWatchers();

    await stopAppRuntime();

    // Open pages are told what of theirs is saved and closed, and what was typed and not written yet is written.
    await noteSockets.close();
    await apiContext.humanNotes?.close();

    // Stop the WS heartbeat sweep before tearing down the WS servers.
    stopWsHeartbeat();
    stopMemberSocketSweep();
    voice?.shutdown();
    shutdownTts();
    stopOwnerAccess();
    stopNoteAccounts();
    accounts.dispose();
    for (const client of memberWss.clients) client.terminate();

    // Close WebSocket connections. Use terminate() during shutdown so lingering
    // PTY/SSE clients cannot hold server.close() open until the force-exit timer.
    for (const client of wsClients) {
      client.terminate();
    }
    wsClients.clear();
    for (const client of ptyWss.clients) {
      client.terminate();
    }
    terminalEngine.killAll();
    // Close WebSocket servers
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await new Promise<void>((resolve) => ptyWss.close(() => resolve()));
    await new Promise<void>((resolve) => memberWss.close(() => resolve()));
    await appShared.close();

    // Close HTTP server
    await new Promise<void>((resolve, reject) => {
      server.closeAllConnections?.();
      server.closeIdleConnections?.();
      server.close((err) => (err ? reject(err) : resolve()));
    });
    setListeningHost(undefined);

    logger.info("Gateway shutdown complete");
  };
}
