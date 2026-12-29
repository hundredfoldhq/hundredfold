/**
 * The periodic refreshes a running gateway keeps doing after boot.
 *
 * Both read the live config at fire time rather than the boot snapshot, so a
 * reload between ticks is respected, and both are unref'd: a background refresh
 * must never be the reason the process stays up.
 */

import type { GatewayEmit } from "../shared/gateway-events.js";
import { ENGINE_HEALTH_REFRESH_INTERVAL_MS } from "../shared/engine-health-interval.js";
import type { HundredfoldConfig } from "../shared/types.js";
import { logger } from "../shared/logger.js";
import { engineLimitsFeed } from "./engine-limits-feed.js";
import { claudeDatedResets } from "./claude-dated-reset.js";
import { claudeWeeklyReset } from "./claude-weekly-reset.js";
import { onClaudeAccountLimited } from "../shared/claude-weekly-reset-store.js";
import { readEngineHealth } from "../shared/engine-health.js";
import { onLateOpencodeDetails } from "../shared/opencode-catalogue.js";
import { observeClaudeCredentialsValid } from "../sessions/claude-auth-watch.js";
import { readClaudeCliUsage } from "../shared/claude-cli-usage.js";
import { resolveBin } from "../shared/resolve-bin.js";
import { checkEngineLogins } from "../sessions/login-watch.js";
import {
  refreshAntigravityModels,
  refreshClaudeModels,
  refreshCodexModels,
  refreshGrokModels,
  refreshHermesModels,
  refreshPiModels,
  refreshOpencodeModels,
  refreshMusecodeModels,
  getModelRegistry,
} from "../shared/models.js";
import { warnUnservedLinks } from "../shared/fallback-chain-served.js";
import { orgRegistry } from "./org-registry.js";
import { opencodeDiscoveryEnv } from "../engines/opencode-launch.js";

/**
 * How often to re-run dynamic engine model discovery while the gateway is up.
 * Discovery otherwise only runs on boot, on config reload, and as a post-failure
 * fallback — so a gateway with multi-day uptime keeps serving a stale catalog and
 * never sees a model published after it booted. Six hours is cheap (a handful of
 * short-lived CLI spawns plus one Anthropic catalog GET) and bounds that staleness.
 */
export const MODEL_REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000;

export { ENGINE_HEALTH_REFRESH_INTERVAL_MS };

export interface BackgroundRefreshes {
  /** Re-discover models now. The config-reload path asks for this directly,
   *  because engine bins and auth may have changed under it. `opencodeAfter` is what opencode's own discovery waits for. */
  refreshModels: (opencodeAfter?: Promise<void>) => void;
  stop: () => void;
}

/** Once the models are discovered: warn about a fallback link naming a model its engine does not serve. Advisory; it never throws. */
function warnAboutUnservedLinks(config: HundredfoldConfig): void {
  try {
    warnUnservedLinks(config, getModelRegistry(config), orgRegistry(config).values());
  } catch (error) {
    logger.warn(`Fallback chain check failed: ${String(error)}`);
  }
}

/**
 * An open Claude login outage closes on proof that the login works, and only a request that needs a working token is
 * that: the CLI's model list and its account come from local files, so a dead token still reads as signed in there.
 * The plan usage is the proof (the CLI asked Anthropic for it as the account), read through the same one-a-minute
 * cache as the Limits page's. Never rejects.
 */
export async function confirmClaudeLogin(config: HundredfoldConfig): Promise<void> {
  try {
    const bin = resolveBin("claude", config.engines.claude?.bin);
    if (await readClaudeCliUsage({ bin })) observeClaudeCredentialsValid();
  } catch (error) {
    logger.debug(`Claude login check failed: ${String(error)}`);
  }
}

/** Re-discover every engine's models, announce it, then warn about fallback links the new catalogs leave unserved. Never rejects. */
async function discoverAllModels(config: HundredfoldConfig, emit: GatewayEmit, opencodeAfter?: Promise<void>): Promise<void> {
  await Promise.all([
    refreshClaudeModels(config).then(() => confirmClaudeLogin(config)),
    refreshCodexModels(config),
    refreshAntigravityModels(config),
    refreshPiModels(config),
    refreshOpencodeModels(config, { secondLook: true, env: opencodeDiscoveryEnv(config), ...(opencodeAfter ? { after: opencodeAfter } : {}) }),
    refreshGrokModels(config),
    refreshMusecodeModels(config),
    refreshHermesModels(config),
  ]).finally(() => {
    emit("engines:updated", {});
    warnAboutUnservedLinks(config);
  });
}

/** Both of Claude's limit resets look after each limits reading. Their terminal runs take turns. */
async function evaluateLimitResets(config: HundredfoldConfig): Promise<void> {
  await Promise.all([claudeWeeklyReset.evaluate(config), claudeDatedResets.evaluate(config)]);
}

/** Lets them hear of a turn that found an account at its limit; answers how to stop them. */
function startLimitResets(getConfig: () => HundredfoldConfig): () => void {
  claudeWeeklyReset.start();
  claudeDatedResets.start();
  onClaudeAccountLimited((account) => {
    const config = getConfig();
    Promise.all([claudeWeeklyReset.accountLimited(config, account), claudeDatedResets.evaluate(config)])
      .catch((error) => logger.warn(`Claude limit reset check failed: ${String(error)}`));
  });
  return () => {
    onClaudeAccountLimited(undefined);
    claudeWeeklyReset.stop();
    claudeDatedResets.stop();
  };
}

/** `opencodeAfter`: what the first opencode discovery waits for (engines/opencode-support-install.ts). */
export function startBackgroundRefreshes(getConfig: () => HundredfoldConfig, emit: GatewayEmit, opencodeAfter?: Promise<void>): BackgroundRefreshes {
  // Fire-and-forget: the registry serves known/synthesized fallbacks until the
  // snapshots land, then the web UI invalidates its cache via engines:updated.
  const refreshModels = (after?: Promise<void>): void => { void discoverAllModels(getConfig(), emit, after); };

  // Reading a limit already writes a fully-spent quota window through to the
  // health store, so this needs no persistence of its own — it only makes the
  // reading exist before a session burns a turn discovering it, and before the
  // Engines page is first opened.
  const refreshEngineHealth = (): void => {
    // Every engine's login, on every profile, account and host: a stated expiry is
    // announced once, well ahead, and a refused or unusable login once per outage.
    void checkEngineLogins(getConfig());
    void engineLimitsFeed.warm(getConfig())
      .then(() => {
        const unhealthy = Object.entries(readEngineHealth())
          .filter(([, health]) => health.state !== "ok")
          .map(([name, health]) => `${name}=${health.state}${health.until ? ` until ${health.until}` : ""}`);
        if (unhealthy.length > 0) logger.info(`Engine health: ${unhealthy.join(", ")}`);
        return evaluateLimitResets(getConfig());
      })
      .catch((error) => logger.warn(`Engine health refresh failed: ${String(error)}`));
  };

  // A slow first `opencode models --verbose` lands its details after the refresh announced the plain list.
  const stopLateDetails = onLateOpencodeDetails(() => emit("engines:updated", {}));

  const stopLimitResets = startLimitResets(getConfig);

  refreshModels(opencodeAfter);
  refreshEngineHealth();
  const timers = [
    setInterval(() => refreshModels(), MODEL_REFRESH_INTERVAL_MS),
    setInterval(refreshEngineHealth, ENGINE_HEALTH_REFRESH_INTERVAL_MS),
  ];
  for (const timer of timers) timer.unref?.();

  return { refreshModels, stop: () => { for (const timer of timers) clearInterval(timer); stopLateDetails(); stopLimitResets(); } };
}
