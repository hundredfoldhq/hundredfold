import { sessionFallbackChain, type SessionFallbackChainOptions } from "../shared/fallback-chain.js";
import { linkModelWritten } from "../shared/fallback-chain-links.js";
import { effectivePosition, nextFallbackLink } from "../shared/fallback-chain-next.js";
import { fallbackLinkLabel, type AccountPick, type FallbackChainSource, type ResolvedFallbackLink, type SessionFallbackChainView } from "../shared/fallback-chain-wire.js";
import type { Session } from "../shared/types.js";
import { readAccountPick } from "./account-pick-meta.js";
import { metaOf, readFallbackHops, readFallbackRun, sessionAtOwnTarget } from "./fallback-run.js";
import { linkRunModel } from "./substitute-model.js";

/**
 * A session's chain as `GET /api/sessions/:id` reports it (`fallback.chain`): the
 * resolved chain, and where the session is on it, read from what the runtime
 * persists in `transportMeta` (`fallback-run.ts` says what and when):
 *
 * - `fallbackRun { source, position, tried, startedAt }`: present only while the
 *   session is off its own target;
 * - `fallbackHops`: the recorded moves, most recent first, at most 20;
 * - `fallbackServedBy { key, label, at }`: the target that served the latest turn.
 *
 * Persisted state is read defensively: a malformed field reads as absent. `next`
 * is what the runtime would pick (`nextFallbackLink`), so the two cannot disagree.
 */
/** The key of the target that served the latest turn, when the session records one. */
function servedKeyOf(meta: Record<string, unknown>): string | null {
  const served = meta.fallbackServedBy;
  const key = typeof served === "object" && served !== null ? (served as { key?: unknown }).key : undefined;
  return typeof key === "string" ? key : null;
}

/** The recorded pick, only while the chain follows it: not once its chain is gone or lost its group, or the session is off Claude. */
function followedPick(meta: Session["transportMeta"], source: FallbackChainSource, links: readonly ResolvedFallbackLink[], engine: string): AccountPick | undefined {
  const recorded = readAccountPick(meta);
  // A boost chose the account whatever chain the session follows; the record stands while the session is still on Claude.
  if (recorded?.reason === "boost") return engine === "claude" ? recorded : undefined;
  return recorded?.source === source && links.some((link) => link.group) ? recorded : undefined;
}

/**
 * The links with the model a move from where the session stands would run, in place of the one a link inherits: an
 * account's `fallbackModelMap` or a stand-in's own model changes it. The link the session stands on has the model it is
 * running (none, when the chain was edited and that link is gone). Keys stay as resolved, since a run is recorded by key; the own target and a model an entry wrote stand.
 */
function linksAsRun({ config, registry, session, employee }: SessionFallbackChainOptions, links: readonly ResolvedFallbackLink[], position: number): ResolvedFallbackLink[] {
  const standing = sessionAtOwnTarget(session) !== session;
  const stoodOn = readFallbackRun(metaOf(session))?.at;
  return links.map((link, at) => {
    if (at === 0 || linkModelWritten(link)) return link;
    const here = standing && at === position && link.engine === session.engine && (stoodOn === undefined || stoodOn === link.key);
    const runs = here ? session.model ?? undefined : linkRunModel(config, registry, session, employee, link);
    const { model: _inherited, ...rest } = link;
    const shown = { ...rest, ...(runs === undefined ? {} : { model: runs }) };
    return { ...shown, label: fallbackLinkLabel(shown) };
  });
}

export function sessionFallbackChainView(options: SessionFallbackChainOptions): SessionFallbackChainView {
  // A session standing on a stand-in has the chain of the target it was moved off: resolve against that.
  const { source, origin, links } = sessionFallbackChain({ ...options, session: sessionAtOwnTarget(options.session) });
  const meta = metaOf(options.session);
  const run = readFallbackRun(meta);
  const position = effectivePosition(links, run);
  const tried = [...(run?.tried ?? []), links[0]!.key, links[position]!.key];
  const hops = readFallbackHops(meta);
  const pick = followedPick(options.session.transportMeta, source, links, options.session.engine);
  // A session waiting on its own target after the chain ran out has nothing next: the wait is what comes before any new run.
  const ranOut = hops[0]?.to === null && options.session.status === "waiting";
  return {
    source,
    origin,
    links: linksAsRun(options, links, position),
    position,
    servedBy: servedKeyOf(meta),
    next: ranOut ? null : nextFallbackLink(links, { position, tried }, options.health, options.now)?.link.key ?? null,
    hops,
    ...(pick ? { pick } : {}),
  };
}
