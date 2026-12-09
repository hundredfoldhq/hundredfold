import { getSession, listChildSessions, updateSession, type UpdateSessionFields } from "../sessions/registry.js";
import { fallbackTargetRefusal } from "../sessions/fallback-target.js";
import type { Session } from "../shared/types.js";
import { orgRegistry } from "./org-registry.js";
import type { ApiContext } from "./api.js";

/**
 * Applying a session's fallback change to the sessions spawned beneath it.
 *
 * A child takes its parent's fallback only at the moment it is created
 * (`childFallbackTarget`), so a change made later never reaches the sessions that already
 * exist. `applyToChildren` on the session update carries it down the tree instead.
 *
 * The walk follows `parentSessionId` at any depth (a cycle or a runaway tree stops it), and
 * counts live sessions only: an archived one is neither written nor counted, though the walk
 * still passes through it to anything beneath.
 */

/** Past any real delegation chain; a tree this deep is a loop. */
const MAX_DEPTH = 64;
/** A cap on one cascade, so a runaway tree cannot turn one click into thousands of writes. */
export const SESSION_CASCADE_MAX = 500;

/** The fields a cascade writes: exactly what the update carried. */
export type SessionFallbackFields = Pick<UpdateSessionFields, "fallbackMode" | "fallbackTarget">;

/** The children of each of `parents` not seen yet (a cycle never walks twice), marked seen. */
function unseenChildren(parents: string[], seen: Set<string>): Session[] {
  const found: Session[] = [];
  for (const parent of parents) {
    for (const child of listChildSessions(parent)) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      found.push(child);
    }
  }
  return found;
}

/** The live sessions below `rootId`, nearest first. `truncated` when the cap stopped the walk. */
export function fallbackDescendants(rootId: string): { sessions: Session[]; truncated: boolean } {
  const sessions: Session[] = [];
  const seen = new Set<string>([rootId]);
  let level = [rootId];
  for (let depth = 0; depth < MAX_DEPTH && level.length > 0; depth++) {
    const children = unseenChildren(level, seen);
    const live = children.filter((child) => !child.archivedAt);
    if (sessions.length + live.length > SESSION_CASCADE_MAX) return { sessions, truncated: true };
    sessions.push(...live);
    level = children.map((child) => child.id);
  }
  return { sessions, truncated: false };
}

/** How many live sessions a cascade from `sessionId` would reach: what the chip's prompt names. */
export function fallbackDescendantCount(sessionId: string): number {
  return sessionId ? fallbackDescendants(sessionId).sessions.length : 0;
}

export interface SessionCascadeProblem {
  sessionId: string;
  error: string;
}

export interface SessionCascadeEntry {
  sessionId: string;
  employee: string | null;
  title: string | null;
}

export interface SessionCascadeOutcome {
  changed: SessionCascadeEntry[];
  failed: SessionCascadeProblem[];
}

const entryOf = (s: Session): SessionCascadeEntry => ({ sessionId: s.id, employee: s.employee ?? null, title: s.title ?? null });

/**
 * Check the change against every descendant before anything is written: a target a child may not have
 * (the same test the child's own update applies, against its own employee) stops the whole cascade.
 */
export function planSessionFallbackCascade(
  rootId: string, fields: SessionFallbackFields, context: ApiContext,
): { ok: true; targets: Session[] } | { ok: false; error: string; failed: SessionCascadeProblem[] } {
  const { sessions, truncated } = fallbackDescendants(rootId);
  if (truncated) {
    const error = `this session has more than ${SESSION_CASCADE_MAX} sessions beneath it, so the fallback was not applied to any of them`;
    return { ok: false, error, failed: [] };
  }
  const target = fields.fallbackTarget;
  const failed: SessionCascadeProblem[] = [];
  if (target) {
    const config = context.getConfig();
    const roster = orgRegistry(config);
    for (const child of sessions) {
      const refusal = fallbackTargetRefusal(config, child, child.employee ? roster.get(child.employee) : undefined, target);
      if (refusal) failed.push({ sessionId: child.id, error: refusal });
    }
  }
  if (failed.length === 0) return { ok: true, targets: sessions };
  const listed = failed.map((f) => `${f.sessionId}: ${f.error}`).join("; ");
  return { ok: false, error: `the fallback cannot be applied to every session beneath this one, so nothing was changed (${listed})`, failed };
}

/** Write the fields to each target, one at a time; a write that fails is named and the rest still go ahead. */
export function writeSessionFallbackCascade(targets: Session[], fields: SessionFallbackFields, context: ApiContext): SessionCascadeOutcome {
  const outcome: SessionCascadeOutcome = { changed: [], failed: [] };
  for (const child of targets) {
    try {
      // Re-read: the walk may be a moment old, and a session removed since has nothing to write to.
      const live = getSession(child.id);
      const written = live ? updateSession(child.id, fields) : undefined;
      if (written) {
        outcome.changed.push(entryOf(written));
        context.emit("session:updated", { sessionId: child.id });
      } else {
        outcome.failed.push({ sessionId: child.id, error: "the session no longer exists" });
      }
    } catch (err) {
      outcome.failed.push({ sessionId: child.id, error: err instanceof Error ? err.message : "the session could not be written" });
    }
  }
  return outcome;
}

/** The request's `applyToChildren` flag: absent is false; anything but a boolean is refused. */
export function parseApplyToChildren(value: unknown): { ok: true; apply: boolean } | { ok: false; error: string } {
  if (value === undefined) return { ok: true, apply: false };
  return typeof value === "boolean" ? { ok: true, apply: value } : { ok: false, error: "applyToChildren must be true or false" };
}

/**
 * A session update's cascade: nothing to do without `applyToChildren`; otherwise the plan, already checked
 * against every descendant, whose `run` writes it once the session's own update has gone through.
 */
export function planSessionCascade(
  body: Record<string, unknown>, sessionId: string, updates: SessionFallbackFields, context: ApiContext,
): { ok: true; run?: () => SessionCascadeOutcome } | { ok: false; body: { error: string; failed?: SessionCascadeProblem[]; changed?: [] } } {
  const flag = parseApplyToChildren(body.applyToChildren);
  if (!flag.ok) return { ok: false, body: { error: flag.error } };
  if (!flag.apply) return { ok: true };
  const fields: SessionFallbackFields = {};
  if (updates.fallbackMode !== undefined) fields.fallbackMode = updates.fallbackMode;
  if (updates.fallbackTarget !== undefined) fields.fallbackTarget = updates.fallbackTarget;
  if (Object.keys(fields).length === 0) {
    return { ok: false, body: { error: "applyToChildren needs a fallbackMode or fallbackTarget to apply" } };
  }
  if (body.engine !== undefined || body.profile !== undefined) {
    return { ok: false, body: { error: "applyToChildren carries only fallbackMode and fallbackTarget; send an engine or profile change on its own" } };
  }
  const plan = planSessionFallbackCascade(sessionId, fields, context);
  if (!plan.ok) return { ok: false, body: { error: plan.error, failed: plan.failed, changed: [] } };
  return { ok: true, run: () => writeSessionFallbackCascade(plan.targets, fields, context) };
}
