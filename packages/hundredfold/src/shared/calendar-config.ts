import { isTimeZone } from "../calendar/time.js";

/** The `calendar` block of config.yaml (specs/013-todo-calendar/data-model.md, "Configuration"). */
export interface CalendarConfig {
  /** The instance switch, read through {@link calendarOn}. On unless `false`: with it off the calendar's routes answer 404. */
  enabled?: boolean;
  /** The zone of a user who has set none. Default: the host's. */
  timeZone?: string;
  google?: {
    clientId?: string;
    /** Sensitive: redacted on GET /api/config, and a `${VAR}` it names is withheld from child processes. */
    clientSecret?: string;
  };
  /** Default 30. */
  maxRunsPerUserPerDay?: number;
  runs?: {
    /** What one person's runs may cost in a month, in US dollars. Unset or null: no limit. 0 stops every run. */
    monthlyUsdPerUser?: number | null;
    /** Let runs start on a model whose cost can't be counted. Default: yes with no monthly limit, no with one; `false` holds them either way. */
    allowUnpricedModels?: boolean;
    /** Runs at once across the instance. Default 2. */
    concurrency?: number;
    /** Minutes a run may take before it is failed. Default 15. */
    deadlineMin?: number;
    /** What a user's own config may pick. Default: the instance defaults only. */
    allowed?: { engines?: string[]; models?: string[]; employees?: string[] };
  };
}

/**
 * Whether this instance has the calendar: yes unless config says `calendar.enabled: false`. Each person still turns on their own
 * (`calendar_owners.enabled`), so an instance that says nothing places nothing and starts no runs until somebody does.
 */
export const calendarOn = (config: { calendar?: CalendarConfig | null }): boolean => config.calendar?.enabled !== false;

type Obj = Record<string, unknown>;

const isObject = (value: unknown): value is Obj => typeof value === "object" && value !== null && !Array.isArray(value);

/** The problem with `value` at `key`, when it is set and fails `ok`. */
function check(key: string, value: unknown, ok: (value: unknown) => boolean, wanted: string): string[] {
  return value === undefined || ok(value) ? [] : [`${key} must be ${wanted} (got ${JSON.stringify(value)})`];
}

const isString = (value: unknown): boolean => typeof value === "string" && value.trim() !== "";
const isBoolean = (value: unknown): boolean => typeof value === "boolean";
const isCount = (value: unknown): boolean => Number.isInteger(value) && (value as number) >= 1;
const isAmount = (value: unknown): boolean => typeof value === "number" && Number.isFinite(value) && value >= 0;
const isNames = (value: unknown): boolean => Array.isArray(value) && value.every(isString);

/** A sub-block of the calendar config, or the problem that it is not a mapping. */
function mapping(key: string, value: unknown): { block: Obj; problems: string[] } {
  if (value === undefined) return { block: {}, problems: [] };
  return isObject(value) ? { block: value, problems: [] } : { block: {}, problems: [`${key} must be a mapping`] };
}

function googleProblems(value: unknown): string[] {
  const { block, problems } = mapping("calendar.google", value);
  // The secret's value is never echoed.
  const secret = block.clientSecret === undefined || isString(block.clientSecret) ? [] : ["calendar.google.clientSecret must be a non-empty string"];
  return [...problems, ...secret, ...check("calendar.google.clientId", block.clientId, isString, "a non-empty string")];
}

function runsProblems(value: unknown): string[] {
  const { block, problems } = mapping("calendar.runs", value);
  const allowed = mapping("calendar.runs.allowed", block.allowed);
  return [
    ...problems,
    ...check("calendar.runs.monthlyUsdPerUser", block.monthlyUsdPerUser, (value) => value === null || isAmount(value), "a number of at least 0, or null for no limit"),
    ...check("calendar.runs.allowUnpricedModels", block.allowUnpricedModels, isBoolean, "a boolean"),
    ...check("calendar.runs.concurrency", block.concurrency, isCount, "a whole number of at least 1"),
    ...check("calendar.runs.deadlineMin", block.deadlineMin, isCount, "a whole number of at least 1"),
    ...allowed.problems,
    ...(["engines", "models", "employees"] as const).flatMap((key) =>
      check(`calendar.runs.allowed.${key}`, allowed.block[key], isNames, "a list of names")),
  ];
}

/** What each of the instance's limits on runs may be, by the name the settings screen and the calendar tool give it (call C75). */
const LIMITS: Readonly<Record<string, readonly [ok: (value: unknown) => boolean, wanted: string]>> = {
  runsPerDay: [isCount, "a whole number of at least 1"],
  monthlyUsd: [(value) => value === null || isAmount(value), "a number of at least 0, or null for no limit"],
  concurrency: [isCount, "a whole number of at least 1"],
  allowUnpricedModels: [isBoolean, "true or false"],
};

export const LIMIT_NAMES: readonly string[] = Object.keys(LIMITS);

/** Why `value` is no value for the limit `name`, or undefined when it is one. */
export function limitProblem(name: string, value: unknown): string | undefined {
  const [ok, wanted] = LIMITS[name] ?? [() => false, "a limit the calendar has"];
  return ok(value) ? undefined : `limits.${name} must be ${wanted}`;
}

export function calendarConfigProblems(value: unknown): string[] {
  const { block, problems } = mapping("calendar", value ?? undefined);
  return [
    ...problems,
    ...check("calendar.enabled", block.enabled, isBoolean, "a boolean"),
    ...check("calendar.timeZone", block.timeZone, isTimeZone, "an IANA time zone"),
    ...check("calendar.maxRunsPerUserPerDay", block.maxRunsPerUserPerDay, isCount, "a whole number of at least 1"),
    ...googleProblems(block.google),
    ...runsProblems(block.runs),
  ];
}

const ENV_REFERENCE = /^\$(?:\{(.+)\}|(.+))$/;

/** The environment variable the OAuth client secret is read from, when config names one instead of holding it. */
export function calendarSecretEnvNames(calendar: unknown): string[] {
  const google = isObject(calendar) ? calendar.google : undefined;
  const secret = isObject(google) ? google.clientSecret : undefined;
  const match = typeof secret === "string" ? ENV_REFERENCE.exec(secret) : null;
  return match ? [(match[1] ?? match[2])!] : [];
}
