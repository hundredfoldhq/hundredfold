import type { BackgroundStatus } from "./background.js";
import type { BuildOutcome, BuiltApp } from "./build.js";
import type { AppDescription } from "./describe.js";
import type { AppStatus, DiscoveredApp } from "./discovery.js";
import type { SettingsSchema } from "./settings.js";

/** What `GET /api/apps` says of an app (contract §9), made from what the gateway read without running it. */

export interface AppRow {
  id: string;
  name: string;
  version?: string;
  enabled: boolean;
  status: AppStatus;
  error?: string;
  warnings: string[];
  build?: string;
  icon: { svg: boolean; name?: string };
  hasPage: boolean;
  hasPanel: boolean;
  commands: Array<{ id: string; title: string; keywords?: string[] }>;
  functions: Array<{ name: string; help?: string; input?: string }>;
  webhooks: Array<{ name: string; help?: string }>;
  background: null | BackgroundStatus;
  hasSettings: boolean;
}

export interface AppDetail extends AppRow {
  skill?: string;
  exports: string[];
  shared: Array<{ key: string; kind: "value" | "list" | "map" }>;
}

export const MAX_ICON_BYTES = 16 * 1024;
export const MAX_ICON_USES = 8;
export const MAX_ICON_REFERENCES = 16;

/** One app as the runtime last read it. */
export interface AppState {
  app: DiscoveredApp;
  /** Null for a folder discovery already refused. */
  outcome: BuildOutcome | null;
  enabled: boolean;
  /** `icon.svg` as found: none, one that is served, one past the size cap, or one that could be slow to draw. */
  icon: "none" | "ok" | "oversize" | "too-complex";
  unstable: boolean;
  /** How its background task is doing; absent, it is stopped. */
  background?: BackgroundStatus;
  /** Warnings from running it: a timer that failed, a preset its engine cannot do. */
  notes: string[];
  /** A shared key stored as one kind and declared as another: the app does not load until that is settled. */
  conflict?: string | null;
}

export function builtOf(state: AppState): BuiltApp | null {
  return state.outcome?.ok && !state.conflict ? state.outcome.app : null;
}

export function errorOf(state: AppState): string | null {
  if (state.app.status === "error") return state.app.error ?? "does not load";
  if (state.outcome && !state.outcome.ok) return state.outcome.error;
  if (state.conflict) return state.conflict;
  return state.unstable ? "unstable" : null;
}

function statusOf(state: AppState, error: string | null): AppStatus {
  if (error !== null) return "error";
  return state.enabled ? "ok" : "disabled";
}

export function settingsSchema(state: AppState): SettingsSchema | null {
  return builtOf(state)?.description.settings ?? null;
}

const ICON_WARNINGS: Partial<Record<AppState["icon"], string>> = {
  oversize: `icon.svg is larger than ${MAX_ICON_BYTES / 1024} KB and is not shown`,
  "too-complex": `icon.svg is not shown: it has a DOCTYPE or entity, more than ${MAX_ICON_USES} <use> elements or more than ${MAX_ICON_REFERENCES} url() references`,
};

function warningsOf(state: AppState): string[] {
  const warning = ICON_WARNINGS[state.icon];
  return [...(warning ? [warning] : []), ...state.notes];
}

const optional = <K extends string>(key: K, value: string | undefined) => (value ? ({ [key]: value } as Record<K, string>) : {});

function described(description: AppDescription, background: BackgroundStatus = { state: "stopped", restarts: 0 }) {
  return {
    commands: description.commands.map(({ id, title, keywords }) => ({ id, title, ...(keywords.length > 0 ? { keywords } : {}) })),
    functions: description.functions.filter((fn) => !fn.internal).map((fn) => ({ name: fn.name, ...optional("help", fn.help), ...optional("input", fn.input) })),
    webhooks: description.webhooks.map((hook) => ({ name: hook.name, ...optional("help", hook.help) })),
    hasPage: description.has.page,
    hasPanel: description.has.panel,
    background: description.has.background ? background : null,
    hasSettings: Object.keys(description.settings ?? {}).length > 0,
  };
}

const UNDESCRIBED = { commands: [], functions: [], webhooks: [], hasPage: false, hasPanel: false, background: null, hasSettings: false };

export function rowOf(state: AppState): AppRow {
  const built = builtOf(state);
  const meta = built?.description.meta ?? {};
  const error = errorOf(state);
  return {
    id: state.app.id,
    name: meta.name ?? state.app.id,
    ...optional("version", meta.version),
    enabled: state.enabled,
    status: statusOf(state, error),
    ...optional("error", error ?? undefined),
    warnings: warningsOf(state),
    ...optional("build", built?.build),
    icon: { svg: state.icon === "ok", ...optional("name", meta.icon) },
    ...(built ? described(built.description, state.background) : UNDESCRIBED),
  };
}

export function detailOf(state: AppState): AppDetail {
  const built = builtOf(state);
  return {
    ...rowOf(state),
    ...optional("skill", built?.description.skill ?? undefined),
    exports: built?.exports ?? [],
    shared: built?.description.shared.map(({ key, kind }) => ({ key, kind })) ?? [],
  };
}
