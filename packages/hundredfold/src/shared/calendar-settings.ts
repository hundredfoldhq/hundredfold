/**
 * Every setting of the calendar's scheduler, in one list (call C75): what it is called in the file and in a change, what the
 * screen calls it, and what it means. The calendar tool's reply, the shipped skill's table and the settings screen read from
 * here or are held to it by a test, so a setting that is added to one place and not the others fails a test. Plain data: the web
 * app imports this file too, so it takes nothing from the gateway.
 */

export interface CalendarSetting {
  /** The name in a change's `set` and in the person's file, `runs.enabled` for one inside another. */
  key: string;
  /** Where it lives: a person's own file (`calendar/<owner>.md`), or the instance's `config.yaml`, which only the operator writes. */
  where: "file" | "instance";
  /** What the settings screen calls it. */
  label: string;
  /** What it means, in a line an agent can act on. */
  meaning: string;
  /** What it may be. */
  values: string;
}

const MIN = "minutes";

export const FILE_SETTINGS: readonly CalendarSetting[] = [
  { key: "employee", where: "file", label: "Agent", meaning: "Who runs the scheduler's sessions; null is a plain session. Only an agent the operator allows (calendar.runs.allowed.employees)", values: "a name, or null" },
  { key: "engine", where: "file", label: "Engine", meaning: "The engine a run uses; null is the instance's default. Only one the operator allows", values: "a name, or null" },
  { key: "model", where: "file", label: "Model", meaning: "The model a run uses; null is the engine's default. Only one the operator allows", values: "a name, or null" },
  { key: "effort", where: "file", label: "Effort", meaning: "How hard the model thinks on a run; null is the model's default", values: "a name, or null" },
  { key: "defaultEstimateMin", where: "file", label: "Default estimate", meaning: `A Todo with no estimate is planned as this long (${MIN})`, values: "a whole number from 1 to 1440" },
  { key: "defaultMinChunkMin", where: "file", label: "Default minimum chunk", meaning: `The shortest block work is cut into (${MIN})`, values: "a whole number from 5 to 480" },
  { key: "bufferBeforeMeetingMin", where: "file", label: "Buffer before meetings", meaning: `Time kept free before a meeting (${MIN})`, values: "a whole number from 0 to 240" },
  { key: "bufferAfterMeetingMin", where: "file", label: "Buffer after meetings", meaning: `Time kept free after a meeting (${MIN})`, values: "a whole number from 0 to 240" },
  { key: "bufferBetweenBlocksMin", where: "file", label: "Buffer between blocks", meaning: `Time kept free between two blocks of work (${MIN})`, values: "a whole number from 0 to 240" },
  { key: "breakAfterMin", where: "file", label: "Break after", meaning: `A break is planned after this long without one (${MIN}); null is no breaks`, values: "a whole number from 15 to 1440, or null" },
  { key: "breakMin", where: "file", label: "Break length", meaning: `How long a planned break is (${MIN}); null is none`, values: "a whole number from 5 to 240, or null" },
  { key: "freezeWindowMin", where: "file", label: "Freeze window", meaning: `A scheduler run does not move a block that starts within this long (${MIN})`, values: "a whole number from 0 to 1440" },
  { key: "horizonDays", where: "file", label: "Plan ahead", meaning: "How far ahead work is planned, in days", values: "a whole number from 1 to 60" },
  { key: "warnMarginDays.soft", where: "file", label: "Warn on soft deadlines", meaning: "Working days before a soft deadline at which it is warned of", values: "a whole number from 0 to 30" },
  { key: "warnMarginDays.hard", where: "file", label: "Warn on hard deadlines", meaning: "Working days before a hard deadline at which it is warned of", values: "a whole number from 0 to 30" },
  { key: "stackLimit", where: "file", label: "Repeats that may pile up", meaning: "How many missed occurrences of a repeating must-do Todo may pile up", values: "a whole number from 1 to 100" },
  { key: "autoScheduleNewPersonalTodos", where: "file", label: "Schedule new personal Todos", meaning: "Whether Todos added to the person's personal board are planned for them", values: "true or false" },
  { key: "runs.enabled", where: "file", label: "AI runs", meaning: "Whether the scheduler's AI runs happen at all. false stops every one (the hourly run, a run a change asks for, Run now) and so spends nothing; blocks are still placed by the settings. Missing means true", values: "true or false" },
  { key: "runs.hourly", where: "file", label: "Run every hour", meaning: "Whether the hourly run includes this calendar. Changes and Run now still start a run", values: "true or false" },
  { key: "dayLoadWarnPercent", where: "file", label: "Mark a day as full", meaning: "A day this full (percent of its free time) is marked", values: "a whole number from 1 to 100" },
  { key: "notify.blockStart", where: "file", label: "Before work starts", meaning: "Tell the person shortly before a block of work starts", values: "true or false" },
  { key: "notify.leadMin", where: "file", label: "How long before", meaning: `How long before a block starts they are told (${MIN})`, values: "a whole number from 0 to 240" },
  { key: "notify.dailyPlan", where: "file", label: "Today's plan", meaning: "Tell the person the day's plan once a day, when their working day starts", values: "true or false" },
];

/** The instance's limits on runs, in `config.yaml` under `calendar`. Named as the settings screen and the tool's `limits` name them. */
export const INSTANCE_SETTINGS: readonly CalendarSetting[] = [
  { key: "limits.runsPerDay", where: "instance", label: "Runs a day", meaning: "Scheduler runs one person may have in a day (calendar.maxRunsPerUserPerDay); 30 when unset", values: "a whole number of at least 1" },
  { key: "limits.monthlyUsd", where: "instance", label: "Cost a month", meaning: "US dollars one person's runs may cost in a month (calendar.runs.monthlyUsdPerUser). null or unset is no limit; 0 stops every run", values: "a number of at least 0, or null" },
  { key: "limits.concurrency", where: "instance", label: "Runs at once", meaning: "Runs going at once across everyone (calendar.runs.concurrency); 2 when unset", values: "a whole number of at least 1" },
  { key: "limits.allowUnpricedModels", where: "instance", label: "Allow models without a known price", meaning: "Whether a run may use a model whose price is not known, so its cost can't be counted (calendar.runs.allowUnpricedModels). Unset follows the monthly limit: allowed with none, held with one", values: "true or false" },
];

export const CALENDAR_SETTINGS: readonly CalendarSetting[] = [...FILE_SETTINGS, ...INSTANCE_SETTINGS];

/** Where each instance limit is in `config.yaml`. */
export const INSTANCE_CONFIG_PATH: Readonly<Record<string, readonly string[]>> = {
  "limits.runsPerDay": ["calendar", "maxRunsPerUserPerDay"],
  "limits.monthlyUsd": ["calendar", "runs", "monthlyUsdPerUser"],
  "limits.concurrency": ["calendar", "runs", "concurrency"],
  "limits.allowUnpricedModels": ["calendar", "runs", "allowUnpricedModels"],
};
