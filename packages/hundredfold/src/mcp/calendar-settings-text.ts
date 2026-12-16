import { FILE_SETTINGS, INSTANCE_SETTINGS } from "../shared/calendar-settings.js";

/**
 * A calendar's settings as an agent reads them (call C75): the file they are in, who may change them, then each one with its
 * value and what it means. Built from the one list of settings (shared/calendar-settings.ts), so a setting added there
 * is told here, and a test holds that to the screen and the skill.
 */

type Obj = Record<string, unknown>;

export interface SettingsReply {
  owner: string;
  /** The person's own file, relative to the instance home. */
  file: string;
  version: string;
  settings: Obj;
  caps: { runsPerDay: { used: number; limit: number }; monthlyUsd: { used: number; limit: number | null } };
  spend?: Array<{ owner: string; name: string; runs: number; costUsd: number; costUnknownRuns: number }>;
  problems: string[];
  warnings?: string[];
  runsHeld?: string | null;
  allowed?: { engines: string[]; models: string[]; employees: string[] };
  /** What the operator's instance says, which an agent without their say-so may read but not change. */
  instance?: { limits: Obj };
  may?: { changeSettings: boolean; changeLimits: boolean };
}

const at = (settings: Obj, key: string): unknown => key.split(".").reduce<unknown>((value, part) => (value as Obj | undefined)?.[part], settings);

const show = (value: unknown): string => (value === null ? "null" : typeof value === "string" ? value : JSON.stringify(value));

const dollars = (amount: number): string => `$${amount.toFixed(2)}`;

function limitsText(reply: SettingsReply): string[] {
  const { runsPerDay, monthlyUsd } = reply.caps;
  const month = monthlyUsd.limit === null ? "no limit" : `${dollars(monthlyUsd.used)} of ${dollars(monthlyUsd.limit)}`;
  const own = reply.spend?.find((row) => row.owner === reply.owner);
  const spent = own ? ` This month: ${own.runs} runs, ${dollars(own.costUsd)}${own.costUnknownRuns > 0 ? `; ${own.costUnknownRuns} runs, cost not known` : ""}.` : "";
  return [
    `Today: ${runsPerDay.used} of ${runsPerDay.limit} runs. Cost this month: ${month}.${spent}`,
    ...INSTANCE_SETTINGS.map((setting) => {
      const name = setting.key.replace("limits.", "");
      const value = name === "runsPerDay" ? runsPerDay.limit : name === "monthlyUsd" ? monthlyUsd.limit : reply.instance?.limits[name];
      return `- ${setting.key} = ${show(value)}: ${setting.meaning}.`;
    }),
  ];
}

function headerText(reply: SettingsReply): string[] {
  const may = reply.may ?? { changeSettings: false, changeLimits: false };
  return [
    `Settings of the calendar of ${reply.owner}, kept in the file ${reply.file} (version ${reply.version}), which its owner may also edit by hand.`,
    may.changeSettings
      ? 'To change some, send op "settings" with args { set: { "runs.enabled": false } } or the nested form { set: { runs: { enabled: false } } }; null turns a setting off where it may be.'
      : "You may read these and not change them: only a session acting for the calendar's owner may.",
    ...(reply.problems.length > 0 ? [`Problems in the file, which hold its runs: ${reply.problems.join("; ")}.`] : []),
    ...(reply.runsHeld ? [`Runs are on hold: ${reply.runsHeld}`] : []),
    ...(reply.warnings ?? []),
  ];
}

const listText = (names: readonly string[]): string => names.join(", ") || "none";

function allowedText(allowed: NonNullable<SettingsReply["allowed"]>): string {
  return `Allowed by the operator: engines ${listText(allowed.engines)}; models ${listText(allowed.models)}; employees ${listText(allowed.employees)}.`;
}

/** The reply to `op: "settings"` with nothing to change. */
export function settingsText(reply: SettingsReply): string {
  const { changeLimits } = reply.may ?? { changeLimits: false };
  return [
    ...headerText(reply),
    "",
    ...FILE_SETTINGS.map((setting) => `- ${setting.key} = ${show(at(reply.settings, setting.key))}: ${setting.meaning}. (${setting.values})`),
    ...(reply.allowed ? [allowedText(reply.allowed)] : []),
    "",
    "The instance's limits on runs, in config.yaml:",
    ...limitsText(reply),
    changeLimits
      ? "You may change them as the operator: args { limits: { monthlyUsd: null } } (null is no limit)."
      : "Only the operator, or a session acting for them, may change the limits.",
  ].join("\n");
}

/** What a change did, as one line. */
export function changedText(owner: string | undefined, set: Obj | undefined, limits: Obj | undefined): string {
  const parts = [
    ...(set ? [`settings of ${owner ? `${owner}'s calendar` : "the calendar you act for"}: ${JSON.stringify(set)}`] : []),
    ...(limits ? [`the instance's limits: ${JSON.stringify(limits)}`] : []),
  ];
  return `Changed ${parts.join(" and ")}.`;
}
