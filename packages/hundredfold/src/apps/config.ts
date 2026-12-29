import type { HundredfoldConfig } from "../shared/types.js";

/** Names the operator wrote. A list that is not a list names nobody, which keeps a mistyped `apps.enabled`
 *  fail-closed instead of enabling everything. */
function namesIn(list: unknown): string[] {
  return Array.isArray(list) ? list.filter((entry): entry is string => typeof entry === "string") : [];
}

/**
 * Is this app enabled?
 *
 * Absence is not enabled: a folder can arrive in the instance home by being copied or written by an agent, and must
 * not start running until somebody has said yes. `disabled` wins over `enabled` when an id is in both, the
 * fail-closed reading.
 */
export function isAppEnabled(id: string, config: Pick<HundredfoldConfig, "apps">): boolean {
  const apps = config.apps;
  if (!apps || typeof apps !== "object") return false;
  if (namesIn(apps.disabled).includes(id)) return false;
  return namesIn(apps.enabled).includes(id);
}

/** The operator's two lists after one decision about one app. Enabling also removes the id from `disabled`, because
 *  `disabled` wins: a stale entry there would make an enable that appears to have worked do nothing. */
export function decidedAppLists(
  apps: { enabled?: unknown; disabled?: unknown } | undefined,
  id: string,
  enabled: boolean,
): { enabled: string[]; disabled: string[] } {
  const without = (list: unknown) => namesIn(list).filter((name) => name !== id);
  return enabled
    ? { enabled: [...without(apps?.enabled), id], disabled: without(apps?.disabled) }
    : { enabled: without(apps?.enabled), disabled: [...without(apps?.disabled), id] };
}

/** `apps.settings.<id>` as the app sees it in `ctx.settings`; anything that is not an object is no settings. */
export function appSettings(id: string, config: Pick<HundredfoldConfig, "apps">): Record<string, unknown> {
  const settings = config.apps?.settings;
  const own = settings && typeof settings === "object" ? (settings as Record<string, unknown>)[id] : undefined;
  return own && typeof own === "object" && !Array.isArray(own) ? { ...(own as Record<string, unknown>) } : {};
}
