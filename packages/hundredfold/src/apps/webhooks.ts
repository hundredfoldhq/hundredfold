import { logger } from "../shared/logger.js";
import { ensureSecret, loadSecretValues, pruneCalls } from "./webhook-store.js";

/** What the runtime keeps for webhooks: each declared one's secret, the rate cap, and the daily pruning of history. */

export const CALLS_PER_MINUTE = 60;
const WINDOW_MS = 60_000;
const DAY_MS = 24 * 60 * 60_000;

/** A database that cannot be written just now must not end the gateway from a timer. */
function pruneQuietly(): void {
  try {
    pruneCalls();
  } catch (err) {
    logger.error(`Could not prune webhook history: ${err instanceof Error ? err.message : err}`);
  }
}

export class AppWebhooks {
  /** When each app's admitted calls came, for the last minute. Only callers with a right secret reach it, so it holds
   *  at most `CALLS_PER_MINUTE` numbers for each app installed. */
  private readonly admitted = new Map<string, number[]>();
  /** When a refusal was last put in each webhook's history. */
  private readonly noted = new Map<string, number>();
  private daily: ReturnType<typeof setInterval> | null = null;

  start(): void {
    loadSecretValues();
    pruneQuietly();
    this.daily = setInterval(pruneQuietly, DAY_MS);
    this.daily.unref();
  }

  stop(): void {
    if (this.daily) clearInterval(this.daily);
    this.daily = null;
  }

  declare(appId: string, names: string[]): void {
    for (const name of names) ensureSecret(appId, name);
  }

  /** Count a call against the app's cap; false past it. */
  admit(appId: string, now = Date.now()): boolean {
    const recent = (this.admitted.get(appId) ?? []).filter((at) => now - at < WINDOW_MS);
    const admitted = recent.length < CALLS_PER_MINUTE;
    if (admitted) recent.push(now);
    this.admitted.set(appId, recent);
    return admitted;
  }

  /** Whether this refusal is the one to record: the first in a minute, so a flood cannot push out the real history. */
  noteRefusal(appId: string, name: string, now = Date.now()): boolean {
    const key = `${appId}/${name}`;
    if (now - (this.noted.get(key) ?? -WINDOW_MS) < WINDOW_MS) return false;
    this.noted.set(key, now);
    return true;
  }
}
