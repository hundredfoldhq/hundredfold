/**
 * Fallback chains: the shapes and sentences shared by the gateway and the web.
 *
 * A chain is an ordered list of targets. Each link names an engine, and may name
 * a profile (a declared account under `engines.claude.accounts`) and a model. A
 * turn that cannot be served by its own target walks the chain in order, trying
 * each target at most once, until one serves it. See docs/fallback-chains.md.
 *
 * Like `fallback-map-wire.ts`, this module is a pure leaf with no imports:
 * `packages/web` aliases it as `@hundredfold/fallback-chain-wire` and bundles it, so the
 * config loader and the Settings editor refuse a broken chain in the same words.
 */

/** One target in a chain, as config spells it in its object form. */
export interface FallbackLink {
  engine: string;
  /** A declared account name under `engines.claude.accounts`. Absent: the
   *  default Claude profile. Only Claude links take a profile. */
  profile?: string;
  /** A model id the engine serves (`provider/model` for opencode). Absent: the
   *  session's own model on the same engine, otherwise the `fallbackModelMap`
   *  translation, otherwise the engine's default. */
  model?: string;
}

/**
 * A chain entry as config may hold it. The string forms are the legacy ones and
 * keep their legacy meaning: an engine name or `claude:<name>` stands for that
 * target followed by its own chain, walked as before; an object is exactly one
 * target.
 */
export type FallbackChainEntry = string | FallbackLink | FallbackGroupEntry;

/** An entry in its object forms: one target, or a group. What an employee's chain holds, and what an editor reads back. */
export type FallbackWrittenEntry = FallbackLink | FallbackGroupEntry;

/**
 * A chain entry that is a set of accounts rather than one target: all Claude
 * accounts, or all opencode accounts. At the head of a chain whose group holds
 * the session's own account, new sessions are spread across the members in
 * proportion to their usage headroom (a weighted split, not the single best). As
 * fallback, the members are tried most headroom first. Each member is an object
 * link with `engine: claude` and an optional `profile`, or `engine: opencode`
 * and the `profile` naming a declared opencode account; never a model.
 */
export interface FallbackGroupEntry {
  group: FallbackLink[];
}

/** The usage headroom of one account of a group, as the balancer ranks it. */
export interface AccountHeadroom {
  /** The per-account store key (`claude`, `claude:<profile key>`, or an opencode account's `opencode/<provider>`). */
  account: string;
  label: string;
  state: "fresh" | "stale" | "unknown" | "exhausted";
  /** Whole percent left on the tightest applicable window; absent when unknown. */
  headroomPercent?: number;
  tightest?: { window: string; usedPercent: number; resetsAt?: string };
  /** ISO time of the usage sample the headroom came from. */
  readingAt?: string;
  /** Its weight in the split of new sessions: its headroom (halved when the reading is stale), 0 at its limit. */
  weight: number;
  /** The weight over the sum of weights, in whole percent. */
  sharePercent: number;
}

/** What the balancer chose for a session, and the ranking it chose from. */
export interface AccountPick {
  /** ISO time. */
  at: string;
  trigger: "start" | "switch";
  /** The subject whose chain holds the group. */
  source: FallbackChainSource;
  /** Index of the group's entry in that chain as written. */
  groupIndex: number;
  /** The account key the session was pinned to. */
  picked: string;
  /** `boost`: the operator's temporary boost chose the account (`boostEndsAt` is when it ends), not a group. */
  reason: "weighted" | "only-candidate" | "no-readings" | "all-exhausted" | "boost";
  /** With the weights at the time, by headroom, highest first. */
  candidates: AccountHeadroom[];
  /** ISO. When the boost that chose the account was due to end; only on a `boost` pick. */
  boostEndsAt?: string;
}

/** Why a link was left without trying it, or why the walk moved past it. */
export type FallbackSkipReason =
  | "tried" // already tried in this run (the loop guard)
  | "not-installed"
  | "scoped" // a department-scoped session runs only on Claude accounts and opencode (in server mode)
  | "remote" // the engine or profile cannot run on the session's host
  | "exhausted" // health says it is at its limit; tried only if nothing else is left
  | "signed-out" // an opencode provider whose key it rejected: never tried until the key changes
  | "model-not-served"
  | "profile-unknown";

/** Why a run moved from one target to the next. */
export type FallbackHopReason =
  | "rate-limit"
  | "quota"
  | "billing" // a prepaid balance ran dry; no clock refills it
  | "retry-exhausted" // the engine gave up on its own provider retries
  | "invalid-model" // a model the target does not serve: on a fallback link, or an opencode model the account is not enabled for (also on the session's own target)
  | "auth"; // a Claude login is refused (a link's profile or the session's own), an opencode provider's key is expired or invalid, or any link's login refused a turn moving off a refused one

/** Limit state of one target, from engine health and the latest limits reading. */
export interface FallbackLinkHealth {
  state: "ok" | "degraded" | "exhausted" | "unknown";
  /** ISO time the limit is expected to clear. */
  until?: string;
  /** Highest used percentage across the account's windows, when a reading has one. */
  usedPercent?: number;
  /** The window that is binding, e.g. "5h" or "weekly". */
  window?: string;
  /** Why an opencode target is out: a spent allowance, a dead key, or a model the account is not enabled for. */
  failureClass?: "quota" | "auth" | "model-access";
}

/** A link as the gateway resolved it for one subject or session. */
export interface ResolvedFallbackLink extends FallbackLink {
  /** Stable identity of the target: see {@link fallbackLinkKey}. */
  key: string;
  /** The per-account store key the target runs as (`claude`, `claude:<profile key>`, `opencode`, ...). */
  account: string;
  /** Short operator-facing name, e.g. "claude · work · sonnet". */
  label: string;
  /** "config" for a written link; "legacy" for one expanded from a string entry's own chain. */
  origin: "config" | "legacy";
  /** The link as config spells it, before the gateway filled in the model it would run
   *  (`model` above is that resolved model). This is what an editor shows as the
   *  operator's choice and writes back; writing `engine`/`profile`/`model` instead would
   *  pin a model the operator never chose. Always set by the gateway. */
  written?: FallbackLink;
  /** Present when the link cannot be used at all for this subject or session. */
  skip?: FallbackSkipReason;
  /** The skip in the gateway's words, when it has more to say than the reason:
   *  for a session on a remote host, which host lacks the engine's CLI. */
  skipDetail?: string;
  health?: FallbackLinkHealth;
  /** An opencode link naming no model: the provider its turns run on (the engine's configured model's), so
   *  health is read under `opencode/<provider>`. Set on a session's or employee's own link only, and never
   *  pins the session's model. */
  healthProvider?: string;
  /** Set on a link that came from a balanced group: see {@link FallbackGroupEntry}. */
  group?: {
    /** The group's entry index in the chain as written. */
    index: number;
    /** The group as config spells it: what an editor writes back. */
    written: FallbackGroupEntry;
    /** The ranking input this member was ordered by. */
    headroom?: AccountHeadroom;
  };
}

/** A link a hop passed over. */
export interface FallbackHopSkip {
  key: string;
  reason: FallbackSkipReason;
  detail?: string;
}

/** One move along a chain, recorded on the session and announced in its transcript. */
export interface FallbackHop {
  at: string;
  from: string; // link key
  to: string | null; // link key; null when the chain ran out and the session waits
  fromLabel: string;
  toLabel: string | null;
  reason: FallbackHopReason;
  /** The failing target's reset, when it stated one. */
  resetsAt?: string;
  /** Links passed over on the way to `to`, with why (`detail`: the link's `skipDetail`). */
  skipped?: FallbackHopSkip[];
}

/**
 * The `meta` of the transcript notice that announces a hop: a `notification`
 * message whose `meta.fallbackHop` is the hop. The web renders it as a card; a
 * notification without the key is an ordinary notice.
 */
export interface FallbackHopNoticeMeta {
  fallbackHop: FallbackHop;
}

/** Where a session's chain came from, highest precedence first. */
export type FallbackChainSource = "session" | "employee" | "account" | "engine" | "none";

/** The written chain a session follows: `id` names the employee, declared account or engine it is written on; absent for `none`. */
export interface FallbackChainOrigin {
  source: Exclude<FallbackChainSource, "session">;
  id?: string;
}

/** A session's chain as the session API reports it (`fallback.chain`). */
export interface SessionFallbackChainView {
  source: FallbackChainSource;
  /** The chain the session follows when it has no target of its own, which is the one an editor opens; a session
   *  with its own target (`source` is `session`) still says it. Absent on an older gateway. */
  origin?: FallbackChainOrigin;
  /** Index 0 is the session's own target; the rest is the chain in order. */
  links: ResolvedFallbackLink[];
  /** Index into `links` of the target the session is on now. */
  position: number;
  /** Key of the target that served the latest turn, if any turn ran. */
  servedBy: string | null;
  /** Key of the target the next limit would move to, if any. */
  next: string | null;
  /** Most recent first, at most 20. */
  hops: FallbackHop[];
  /** What the balancer picked when the session started or switched onto Claude, when it did. */
  pick?: AccountPick;
}

/** A Claude profile a chain link may name. */
export interface FallbackProfileOption {
  name: string;
  account: string;
  /** The profile directory: on the gateway, or on `remote.host` when that is set. */
  configDir: string;
  /** Set for an account declared on another host (`remoteHost`): only a remote employee on the same
   *  `destination` (`user@host`, or the bare host with no user) can fall back to it. Absent: a local profile. */
  remote?: { host: string; destination: string };
}

/** Where an employee runs, as an account is matched to it: `destination` is `user@host`, or the bare host with no user. Absent for a local employee. */
export interface FallbackEmployeeHost {
  host: string;
  destination: string;
}

/**
 * Why a declared account may not be named by an employee's chain, or undefined when it may: a remote
 * employee falls back only to an account declared on its own `user@host`, a local one to no remote
 * account. `at` is the sentence's subject (`fallback[0]: profile "x"`); `remote` is the account's
 * `remote` (absent for a local profile). A name that is declared nowhere is not this function's: the
 * validator refuses it as naming no account.
 */
export function employeeProfileHostProblem(at: string, remote: { destination: string } | undefined, employee: FallbackEmployeeHost | undefined): string | undefined {
  if (!employee) return remote ? `${at} is declared on ${remote.destination}; a local agent falls back only to a local account` : undefined;
  if (!remote) return `${at} is a local profile; a remote agent falls back only to an account declared with remoteHost ${employee.host}`;
  return remote.destination === employee.destination ? undefined : `${at} is declared on ${remote.destination}, not ${employee.destination}`;
}

/** One editable chain: an engine default, a declared account's, or an employee's. */
export interface FallbackChainSubject {
  kind: "engine" | "account" | "employee";
  /** Engine name, account name, or employee name. */
  id: string;
  /** The target the chain falls back from (the employee's own target; for an engine
   *  or account, its default model). */
  primary: ResolvedFallbackLink | null;
  /** The chain as written, normalised to links; a group entry is kept whole. Null: the
   *  subject writes none (an employee then inherits; an engine or account has no fallback). */
  configured: FallbackWrittenEntry[] | null;
  /** True when `configured` came from string entries, whose own chains expand. */
  legacy: boolean;
  /** What would run, in order, after legacy expansion and de-duplication. */
  effective: ResolvedFallbackLink[];
  /** An employee only: where `effective` comes from. `employee` is its own chain; an
   *  inherited one is its declared account's (`account`, named by `sourceId`) or its
   *  engine's (`engine`, named by `sourceId`); `none` is a named profile that is not
   *  declared, which has no fallback. The gateway decides this, so a client never
   *  reconstructs it. */
  source?: Exclude<FallbackChainSource, "session">;
  sourceId?: string;
  /** An employee or engine subject whose chain has a home group: what a new session would pick now. */
  startPick?: AccountPick;
  /** What is wrong with the chain the subject wrote. A repeated target is tolerated (the
   *  chain is kept and lists it once); an employee whose YAML chain failed validation at
   *  load inherits instead. Absent when nothing is wrong. */
  problems?: string[];
}

/** `GET /api/fallback-chains` (with `?employee=<name>` an employee subject is added). */
export interface FallbackChainsResponse {
  profiles: FallbackProfileOption[];
  subjects: FallbackChainSubject[];
}

const CONTROL_CHARACTER_RE = new RegExp("[\\u0000-\\u001f\\u007f]");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/**
 * One entry as a link, or null when it is neither form. `claude:<name>` becomes a
 * Claude link on that profile and any other string an engine-only link; whether
 * the names exist is {@link fallbackChainProblems}'s question, not this one's.
 */
export function fallbackLinkOf(entry: unknown): FallbackLink | null {
  if (typeof entry === "string") {
    const text = entry.trim();
    if (!text) return null;
    if (text.startsWith("claude:")) return { engine: "claude", profile: text.slice("claude:".length) };
    return { engine: text };
  }
  if (!isRecord(entry)) return null;
  const engine = optionalText(entry.engine);
  if (!engine) return null;
  const profile = optionalText(entry.profile);
  const model = optionalText(entry.model);
  return { engine, ...(profile ? { profile } : {}), ...(model ? { model } : {}) };
}

/** Whether the entry is spelled as a group (it carries a `group` key), valid or not. */
function isGroupShaped(entry: unknown): entry is Record<string, unknown> {
  return isRecord(entry) && entry.group !== undefined;
}

/**
 * The entry as a group, or null when it is not one: its members as links, in the
 * order written. A member that is not an object link (a string, a nested group)
 * is left out here; {@link fallbackChainProblems} is what refuses it.
 */
export function fallbackGroupOf(entry: unknown): FallbackGroupEntry | null {
  if (!isRecord(entry) || !Array.isArray(entry.group)) return null;
  return { group: entry.group.flatMap((member) => (isRecord(member) ? (fallbackLinkOf(member) ?? []) : [])) };
}

/** Identity of a target: two links with the same key are the same target. */
export function fallbackLinkKey(link: FallbackLink): string {
  return `${link.engine}|${link.profile ?? ""}|${link.model ?? ""}`;
}

/** Operator-facing name of a link, e.g. "claude · work · sonnet" or "opencode · openrouter/x". */
export function fallbackLinkLabel(link: FallbackLink): string {
  return [link.engine, link.profile, link.model].filter(Boolean).join(" · ");
}

/** An opencode account as a chain link's validation sees it (`engines.opencode.accounts`). */
export interface FallbackOpencodeAccount {
  name: string;
  /** The provider id links name: `<provider>/<model>`. */
  provider: string;
  /** The model ids the account serves, without the provider. Absent: not known (a built-in provider, or the catalogue is not). */
  models?: readonly string[];
  keyEnv?: string;
  /** The gateway's environment has no value for `keyEnv`. Set only where an environment is known (never in the web). */
  keyMissing?: boolean;
  /** The account's base has models but its endpoint records have not loaded, so its staged block would be empty. */
  unstaged?: boolean;
}

/** What chain validation knows of opencode's models and accounts. */
export interface FallbackOpencodeContext {
  accounts: readonly FallbackOpencodeAccount[];
  /** The provider ids of opencode's catalogue. Absent or empty: the catalogue is not known, so no provider is called unknown. */
  providers?: ReadonlySet<string>;
}

/** What the validator needs to know about the instance. */
export interface FallbackChainContext {
  /** Every engine name this build knows. */
  engines: readonly string[];
  /** Declared account names under `engines.claude.accounts`. */
  profiles: ReadonlySet<string>;
  /** Declared account names under `engines.opencode.accounts`: what an opencode group member's `profile` is checked against. Absent: the names are not checked. */
  opencodeProfiles?: ReadonlySet<string>;
  /** The engine the chain's own target runs on, where it is known (an employee's engine; an engine or account chain's own). Absent: taken from `self`, and unchecked when neither is known. An opencode group is valid only where this is opencode. */
  ownEngine?: string;
  /** The target the chain falls back from, where it is known: a link equal to it
   *  is refused. For an engine default it is `{engine}`, for an account
   *  `{engine: "claude", profile}`. */
  self?: FallbackLink;
  /** Asked about each duplicate; returning true tolerates it (the first entry stays and
   *  no problem is reported). The loader tolerates what the legacy validator accepted. */
  onDuplicate?: (duplicate: FallbackChainDuplicate) => boolean;
  /** opencode's accounts and catalogue, where they are known: an opencode link is then
   *  checked against them. Absent (a config load, which has no catalogue): nothing is. */
  opencode?: FallbackOpencodeContext;
}

/** A chain entry that repeats an earlier one, as {@link FallbackChainContext.onDuplicate} sees it. */
export interface FallbackChainDuplicate {
  where: string;
  chain: readonly unknown[];
  index: number;
  first: number;
  problem: string;
}

function profileProblems(where: string, link: FallbackLink, ctx: FallbackChainContext): string[] {
  if (link.profile === undefined) return [];
  if (link.engine !== "claude") return [`${where}: only a claude target takes a profile`];
  return ctx.profiles.has(link.profile) ? [] : [`${where}: profile "${link.profile}" names no account under engines.claude.accounts`];
}

function modelProblems(where: string, entry: unknown): string[] {
  if (!isRecord(entry) || entry.model === undefined) return [];
  const { model } = entry;
  return typeof model === "string" && model.trim() && !CONTROL_CHARACTER_RE.test(model) ? [] : [`${where}.model must be a model id`];
}

/**
 * What is wrong with an opencode link `provider/model` given what is known of the
 * accounts and the catalogue: a model its account does not serve, an account whose
 * key variable is unset (server side only), a provider that is neither an account's
 * nor in the catalogue (only when the catalogue is known). Advisory: the catalogue
 * is not known at config load, so a chain is never refused for these.
 */
export function opencodeLinkProblems(where: string, link: FallbackLink, opencode: FallbackOpencodeContext | undefined): string[] {
  if (!opencode || link.engine !== "opencode" || link.model === undefined) return [];
  const slash = link.model.indexOf("/");
  if (slash <= 0) return [];
  const provider = link.model.slice(0, slash);
  const account = opencode.accounts.find((a) => a.provider === provider);
  if (account) return accountLinkProblems(where, link.model, link.model.slice(slash + 1), account);
  const known = opencode.providers;
  return known && known.size > 0 && !known.has(provider) ? [`${where}: provider "${provider}" is not in opencode's catalogue or engines.opencode.accounts`] : [];
}

function accountLinkProblems(where: string, id: string, model: string, account: FallbackOpencodeAccount): string[] {
  return [
    ...(account.models !== undefined && !account.models.includes(model) ? [`${where}: model "${id}" is not served by account "${account.name}"`] : []),
    ...(account.unstaged ? [`${where}: account "${account.name}": the base's endpoints are not known yet (model details have not loaded)`] : []),
    ...(account.keyMissing && account.keyEnv ? [`${where}: account "${account.name}" has no key: ${account.keyEnv} is not set`] : []),
  ];
}

function entryProblems(where: string, entry: unknown, ctx: FallbackChainContext): string[] {
  const link = fallbackLinkOf(entry);
  if (!link) return [`${where} must be an engine name or a mapping with engine, profile and model`];
  const engine = ctx.engines.includes(link.engine) ? [] : [`${where}: "${link.engine}" is not a known engine (${ctx.engines.join(", ")})`];
  return [...engine, ...profileProblems(where, link, ctx), ...modelProblems(where, entry), ...opencodeLinkProblems(where, link, ctx.opencode)];
}

/** The refusals of one opencode group member: it names its account with `profile`, a declared opencode account, and no model. */
function opencodeMemberProblems(at: string, member: unknown, link: FallbackLink, ctx: FallbackChainContext): string[] {
  if (link.profile === undefined) return [`${at}: an opencode group member names its account with profile`];
  const modelNamed = isRecord(member) && member.model !== undefined ? [`${at}: a group member is an account, so it names no model`] : [];
  const unknown = ctx.opencodeProfiles && !ctx.opencodeProfiles.has(link.profile) ? [`${at}: profile "${link.profile}" names no account under engines.opencode.accounts`] : [];
  return [...unknown, ...modelNamed];
}

/** `mixed`: the group's members are not on one engine, which is the one problem reported for them (what each would need as its engine's member is moot). */
/** What the member's own engine asks of it: a Claude account is a declared profile or the default login, an opencode account a declared one named by `profile`; neither names a model. */
function memberEngineProblems(at: string, member: unknown, link: FallbackLink, ctx: FallbackChainContext): string[] {
  if (link.engine === "opencode") return opencodeMemberProblems(at, member, link, ctx);
  if (link.engine !== "claude") return [];
  return [...profileProblems(at, link, ctx), ...(isRecord(member) && member.model !== undefined ? [`${at}: a group member is an account, so it names no model`] : [])];
}

function groupMemberProblems(at: string, member: unknown, ctx: FallbackChainContext, seen: Set<string>, mixed: boolean): string[] {
  if (typeof member === "string") return [`${at} must be a mapping with engine claude and an optional profile, not a string`];
  if (isGroupShaped(member)) return [`${at}: a group cannot hold another group`];
  const link = fallbackLinkOf(member);
  if (!link) return [`${at} must be a mapping with engine claude and an optional profile`];
  const own = mixed ? [] : memberEngineProblems(at, member, link, ctx);
  const key = fallbackLinkKey(link);
  if (seen.has(key)) own.push(`${at} (${fallbackLinkLabel(link)}) repeats an earlier member of this group: list each account once`);
  seen.add(key);
  return own;
}

/** The engines the members of a group run on, in the order first written (members that are not links are the members' own problem). */
function groupEngines(group: readonly unknown[]): string[] {
  return [...new Set(group.flatMap((member) => (isGroupShaped(member) ? [] : (fallbackLinkOf(member)?.engine ?? []))))];
}

/** What a group's engines say of the group as a whole: one engine, Claude or opencode, and an opencode group only where the chain's own target runs on opencode. */
function groupEngineProblems(at: string, group: readonly unknown[], ctx: FallbackChainContext): string[] {
  const engines = groupEngines(group);
  if (engines.length > 1) return [`${at}: a group's members all run on one engine`];
  const [engine] = engines;
  if (engine !== undefined && engine !== "claude" && engine !== "opencode") return [`${at}: a group holds Claude or opencode accounts only`];
  const own = ctx.ownEngine ?? ctx.self?.engine;
  if (engine === "opencode" && own !== undefined && own !== "opencode") {
    return [`${at}: an opencode group balances an opencode session's own model; put it in an opencode agent's chain or engines.opencode.fallback`];
  }
  return [];
}

/** What is wrong with a group entry itself: its shape, its size, its engine and each member. */
function groupProblems(at: string, entry: Record<string, unknown>, ctx: FallbackChainContext): string[] {
  const { group } = entry;
  if (!Array.isArray(group)) return [`${at}.group must be a list of Claude accounts`];
  const extra = Object.keys(entry).filter((key) => key !== "group");
  const problems = [
    ...(extra.length > 0 ? [`${at} holds only "group"; remove ${extra.map((key) => `"${key}"`).join(", ")}`] : []),
    ...(group.length < 2 ? [`${at}.group needs at least two accounts to balance between`] : []),
    ...groupEngineProblems(`${at}.group`, group, ctx),
  ];
  const seen = new Set<string>();
  const mixed = groupEngines(group).length > 1;
  group.forEach((member, index) => problems.push(...groupMemberProblems(`${at}.group[${index}]`, member, ctx, seen, mixed)));
  return problems;
}

/** The targets one valid entry stands for, with where each is written: the link itself, or each member of a group. */
function writtenTargets(entry: unknown, at: string): Array<{ link: FallbackLink; at: string; member: boolean }> {
  const group = fallbackGroupOf(entry);
  if (group) return group.group.map((link, index) => ({ link, at: `${at}.group[${index}]`, member: true }));
  const link = fallbackLinkOf(entry);
  return link ? [{ link, at, member: false }] : [];
}

interface ChainWalk {
  where: string;
  chain: readonly unknown[];
  ctx: FallbackChainContext;
  /** Each target seen so far: the entry that holds it and where it is written. */
  seen: Map<string, { index: number; at: string }>;
}

/** The own-target and repeated-target problems of one valid entry. A group member may be the chain's own account: that is how balancing is switched on. */
function targetProblems(walk: ChainWalk, entry: unknown, index: number): string[] {
  const { where, chain, ctx, seen } = walk;
  const selfKey = ctx.self ? fallbackLinkKey(ctx.self) : undefined;
  const problems: string[] = [];
  for (const { link, at, member } of writtenTargets(entry, `${where}[${index}]`)) {
    const key = fallbackLinkKey(link);
    if (key === selfKey && !member) {
      problems.push(`${at} (${fallbackLinkLabel(link)}) is the target this chain falls back from; give it another profile or model`);
      continue;
    }
    const first = seen.get(key);
    if (first === undefined) {
      seen.set(key, { index, at });
      continue;
    }
    const problem = `${at} duplicates ${first.at} (${fallbackLinkLabel(link)}): a chain tries each target once, so list it once`;
    if (!ctx.onDuplicate?.({ where, chain, index, first: first.index, problem })) problems.push(problem);
  }
  return problems;
}

/**
 * Problems with one chain (empty = valid). Refused: an entry of neither form, an
 * unknown engine, a profile on a non-Claude link or naming no declared account,
 * a model that is not an id, a link that is the chain's own target, and a link
 * listed twice. Distinct targets are all accepted, including the same engine on
 * another profile or model. A group entry (`{ group: [...] }`) holds at least two
 * distinct accounts of one engine, none naming a model, and no strings or nested
 * groups: Claude accounts (each a declared profile or the default login), or opencode
 * accounts (each naming a declared account with `profile`), the latter only in a chain
 * whose own target runs on opencode. Its members count as links for the duplicate
 * rule, and may include the chain's own account.
 */
export function fallbackChainProblems(where: string, chain: unknown, ctx: FallbackChainContext): string[] {
  if (chain === undefined) return [];
  if (!Array.isArray(chain)) return [`${where} must be a list of fallback targets`];
  const problems: string[] = [];
  const walk: ChainWalk = { where, chain, ctx, seen: new Map() };
  chain.forEach((entry, index) => {
    const at = `${where}[${index}]`;
    const own = isGroupShaped(entry) ? groupProblems(at, entry, ctx) : entryProblems(at, entry, ctx);
    problems.push(...own);
    if (own.length === 0) problems.push(...targetProblems(walk, entry, index));
  });
  return problems;
}
