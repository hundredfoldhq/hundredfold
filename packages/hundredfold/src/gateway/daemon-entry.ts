/**
 * Entry point for the daemon child process.
 * Spawned by lifecycle.ts startDaemon().
 */
import "../shared/adopt-legacy-env-entry.js";
import { assertNativeRuntime } from "../shared/runtime-guard.js";
import { logger, logStartFailure } from "../shared/logger.js";
import { recordStartSignals } from "./start-signals.js";

// Stdio is ignored in daemon mode, so whatever ends a start has to reach gateway.log.
const startupOver = recordStartSignals();

try {
  // Verify the native addons load on this system BEFORE the imports below pull them
  // in (via lifecycle → server → registry). One that cannot load would otherwise
  // crash the daemon with no visible output. The static imports are therefore deferred
  // to dynamic imports that run only after the guard passes.
  assertNativeRuntime(logStartFailure);

  // Before anything else: a gateway started from inside a session must outlive that session's stop.
  const { leaveSessionScope } = await import("../work-grants/session-scope.js");
  const stuckInSession = leaveSessionScope();

  const { loadConfig } = await import("../shared/config.js");
  const { daemonGivesWay, startForeground } = await import("./lifecycle.js");
  const { reportRegistryFault } = await import("../shared/registry-fault.js");

  // Safety-net: log uncaught exceptions / unhandled rejections instead of letting them
  // silently kill the daemon process.
  process.on("uncaughtException", (err) => {
    logger.error(`Uncaught exception: ${err?.stack ?? err}`);
    reportRegistryFault(err, "uncaught exception");
    // Do NOT re-throw or exit — keep the daemon alive.
  });

  process.on("unhandledRejection", (reason) => {
    const msg = reason instanceof Error ? reason.stack ?? reason.message : String(reason);
    logger.error(`Unhandled promise rejection: ${msg}`);
    reportRegistryFault(reason, "unhandled rejection");
  });

  if (stuckInSession) logger.warn(stuckInSession);

  const config = loadConfig();
  if (daemonGivesWay()) {
    logger.info("Another start of this gateway is under way; leaving it to that one.");
    process.exit(0);
  }
  await startForeground(config);
  startupOver();
} catch (err) {
  logStartFailure(`Daemon failed to start: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
  process.exit(1);
}
