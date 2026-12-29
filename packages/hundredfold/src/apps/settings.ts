import { resolveEnvVar } from "../shared/env-ref.js";
import type { Literal } from "./describe.js";

/** An app's settings (research R12): what `ctx.settings` holds, what the settings route shows, and what it will save. */

export type SettingsSchema = Record<string, Record<string, Literal>>;
type Values = Record<string, unknown>;

/** The one way a stored setting names an environment variable (research R12). Any other text, `$` or not, is the value. */
const REFERENCE = /^\$\{([A-Za-z_]\w*)\}$/;

const variableOf = (value: unknown) => (typeof value === "string" ? REFERENCE.exec(value)?.[1] : undefined);

function declaredDefaults(schema: SettingsSchema): Values {
  return Object.fromEntries(Object.entries(schema).flatMap(([key, spec]) => (spec.default === undefined ? [] : [[key, spec.default]])));
}

function isSecret(schema: SettingsSchema, key: string): boolean {
  return Object.hasOwn(schema, key) && schema[key]!.type === "secret";
}

function booleanFrom(text: string): boolean | undefined {
  const word = text.trim().toLowerCase();
  return word === "true" || word === "false" ? word === "true" : undefined;
}

const FROM_TEXT: Record<string, (text: string) => unknown> = {
  number: (text) => (text.trim() === "" ? undefined : Number(text)),
  boolean: booleanFrom,
};

/** A variable's text as its setting's type. A variable that is unset, or not a value the setting takes, leaves the setting out. */
function fromVariable(spec: Record<string, Literal> | undefined, reference: string): unknown {
  const text = resolveEnvVar(reference);
  if (text === undefined || !spec) return text;
  const convert = typeof spec.type === "string" && Object.hasOwn(FROM_TEXT, spec.type) ? FROM_TEXT[spec.type] : undefined;
  const value = convert ? convert(text) : text;
  return checkValue(spec, value) === null ? value : undefined;
}

/** What the app's code is given: declared defaults under the stored values, environment references expanded. */
export function resolveSettings(schema: SettingsSchema | null, stored: Values): Values {
  const declared = schema ?? {};
  const resolved = Object.entries({ ...declaredDefaults(declared), ...stored }).map(([key, value]) => {
    const spec = Object.hasOwn(declared, key) ? declared[key] : undefined;
    return [key, variableOf(value) ? fromVariable(spec, value as string) : value] as const;
  });
  return Object.fromEntries(resolved.filter(([, value]) => value !== undefined));
}

function secretState(value: unknown): { set: boolean; envRef?: string } {
  if (value === undefined || value === null || value === "") return { set: false };
  // Only the name inside a whole reference is ever shown: any other text may be the secret itself.
  const envRef = variableOf(value);
  return { set: true, ...(envRef ? { envRef } : {}) };
}

/** The values the settings form is drawn from. A secret is only ever whether it is set. */
export function presentSettings(schema: SettingsSchema, stored: Values): Values {
  const defaults = declaredDefaults(schema);
  return Object.fromEntries(
    Object.keys(schema).flatMap((key) => {
      if (isSecret(schema, key)) return [[key, secretState(stored[key])]];
      const value = stored[key] ?? defaults[key];
      return value === undefined ? [] : [[key, value]];
    }),
  );
}

function numberProblem(spec: Record<string, Literal>, value: unknown): string | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return "must be a number";
  if (typeof spec.min === "number" && value < spec.min) return `must be at least ${spec.min}`;
  return typeof spec.max === "number" && value > spec.max ? `must be at most ${spec.max}` : null;
}

function urlProblem(value: unknown): string | null {
  return typeof value === "string" && URL.canParse(value) ? null : "must be a URL";
}

const CHECKS: Record<string, (spec: Record<string, Literal>, value: unknown) => string | null> = {
  text: (_spec, value) => (typeof value === "string" ? null : "must be text"),
  secret: (_spec, value) => (typeof value === "string" ? null : "must be text"),
  url: (_spec, value) => urlProblem(value),
  number: numberProblem,
  boolean: (_spec, value) => (typeof value === "boolean" ? null : "must be true or false"),
};

function checkValue(spec: Record<string, Literal>, value: unknown): string | null {
  const { type } = spec;
  const check = typeof type === "string" && Object.hasOwn(CHECKS, type) ? CHECKS[type] : undefined;
  if (!check) return `has a type this version does not know: ${String(type)}`;
  // A reference is checked when it is read: the variable can change without a save.
  return value === null || variableOf(value) ? null : check(spec, value);
}

function problemWith(schema: SettingsSchema, key: string, value: unknown): string | null {
  return Object.hasOwn(schema, key) ? checkValue(schema[key]!, value) : "is not a setting of this app";
}

export type SettingsSave = { ok: true; stored: Values } | { ok: false; key: string; error: string };

/** The stored settings after a save. The values given replace the declared ones; a secret left out is kept, and `null`
 *  removes one. Stored keys the app no longer declares are left alone. */
export function saveSettings(schema: SettingsSchema, stored: Values, values: Values): SettingsSave {
  for (const [key, value] of Object.entries(values)) {
    const problem = problemWith(schema, key, value);
    if (problem) return { ok: false, key, error: `${key} ${problem}` };
  }
  const kept = Object.entries(stored).filter(([key]) => !Object.hasOwn(schema, key) || (isSecret(schema, key) && !Object.hasOwn(values, key)));
  const next = { ...Object.fromEntries(kept), ...values };
  return { ok: true, stored: Object.fromEntries(Object.entries(next).filter(([, value]) => value !== null)) };
}
