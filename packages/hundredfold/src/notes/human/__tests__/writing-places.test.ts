import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * specs/025-notes-canvas, T011: a new place that writes a text which can start or steer an agent fails here until somebody
 * has said who it records (notes/human/authors.ts). Each list below is every such place there is. To add one: name its
 * writers, or add it to the list with why nobody can be named.
 *
 * It reads the source as text, so it cannot see: SQL whose table name is held in a variable; a write under another name than
 * the ones below (a new function, or a file written by a path built elsewhere); whether the writers a call names are the
 * right ones; and anything written outside this package (a shell, another process, an older gateway). Words those change
 * read as `unrecorded`, because they no longer match what was last recorded.
 */

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/** The functions through which a text is written. */
const WRITE_FUNCTIONS = [
  "createWorkItem", "createWorkItemIdempotent", "updateWorkItem", "updateWorkItemConditional",
  "addComment", "addCommentSilently", "editComment",
  "createProject", "updateProject", "createFromBody", "updateFromBody",
  "writeSeries", "saveJobs", "saveConfigAtomic", "writeConfigFile", "patchConfigFile",
];

/** Where SQL writes one of the texts, and how it is recorded there. */
const SQL_WRITES: Record<string, { count: number; records: boolean; why?: string }> = {
  "calendar/series.ts": { count: 1, records: true },
  "work-items/comment-add.ts": { count: 1, records: true },
  "work-items/comments.ts": { count: 2, records: true },
  "work-items/projects.ts": { count: 2, records: true },
  "work-items/store.ts": { count: 3, records: true },
  "work-items/migrate.ts": { count: 1, records: false, why: "copies the rows of an older table, words unchanged" },
  "work-items/retired-approvals.ts": { count: 1, records: false, why: "an upgrade's own comment: it has no row, so it reads as unrecorded" },
  "work-items/transitions.ts": { count: 1, records: false, why: "writes a status, no words" },
};

const NO_WORDS = "writes no words that are recorded";
const OWN_SENTENCE = "the gateway's own sentence, which may quote anybody: unrecorded";
const OUTSIDE = "words from outside, with no writer to name: unrecorded";
const FILE_ONLY = "rewrites a file and names nobody: changed words read as unrecorded";

/** Calls that name no writers, as `file function`, and why that is right. Every other call must name them. */
const UNNAMED: Record<string, [count: number, why: string]> = {
  "apps/host/todos.ts addComment": [1, OUTSIDE],
  "apps/host/todos.ts createWorkItem": [1, OUTSIDE],
  "calendar/google/context.ts addComment": [1, OUTSIDE],
  "calendar/google/context.ts updateWorkItem": [1, OUTSIDE],
  "calendar/google/links.ts createWorkItem": [1, OUTSIDE],
  "board-walk/apply.ts addComment": [1, OWN_SENTENCE],
  "decisions/service.ts addCommentSilently": [1, OWN_SENTENCE],
  "gateway/todo-comment-routing.ts addComment": [4, OWN_SENTENCE],
  "work-items/child-settle-wake.ts addComment": [1, OWN_SENTENCE],
  "work-items/quiet-watch.ts addComment": [3, OWN_SENTENCE],
  "work-items/restart-block-note.ts addComment": [1, OWN_SENTENCE],
  "work-items/comment-add.ts addCommentSilently": [1, "addComment hands its caller's input through, writers and all"],
  "work-items/review-handoff.ts addComment": [1, "hands through the author it is given, writers and all"],
  "calendar/plan-routes.ts updateWorkItemConditional": [1, NO_WORDS],
  "calendar/series-start.ts updateWorkItem": [1, NO_WORDS],
  "calendar/series.ts writeSeries": [1, NO_WORDS],
  "cron/retired-jobs.ts saveJobs": [1, NO_WORDS],
  "cron/scheduler.ts saveJobs": [1, NO_WORDS],
  "gateway/cron-api.ts saveJobs": [1, "saveWritten records beside it"],
  "gateway/api.ts saveConfigAtomic": [2, "PUT /api/config records hooks beside it; onboarding changes no hook of a person's"],
  "gateway/apps-config.ts saveConfigAtomic": [1, NO_WORDS],
  "board-walk/seed.ts saveConfigAtomic": [1, NO_WORDS],
  "calendar/runs/routes.ts patchConfigFile": [1, NO_WORDS],
  "cli/setup-engines.ts patchConfigFile": [1, NO_WORDS],
  "cli/setup-port.ts patchConfigFile": [1, NO_WORDS],
  "gateway/board-hooks-api.ts patchConfigFile": [1, NO_WORDS],
  "instances/create.ts patchConfigFile": [1, NO_WORDS],
  "instances/switchover.ts writeConfigFile": [1, FILE_ONLY],
  "migrations/sync-template-skills.ts writeConfigFile": [1, FILE_ONLY],
  "shared/config-document.ts writeConfigFile": [1, FILE_ONLY],
  "shared/config.ts writeConfigFile": [1, FILE_ONLY],
  "shared/retired-plugins.ts writeConfigFile": [1, FILE_ONLY],
};

/** A write function handed on as a value, which the check of its calls cannot follow. */
const HANDED_ON: Record<string, number> = {
  "accounts/member-projects.ts updateFromBody": 2,
  "gateway/projects-api.ts updateFromBody": 1,
  "cli/opencode-fallback-command.ts saveConfigAtomic": 2,
};

/** The files that name `cron/jobs.json`, any of which could write it. */
const NAMES_JOBS_FILE = [
  "board-walk/job.ts", "calendar/runs/job.ts", "cli/setup.ts", "cron/jobs.ts", "gateway/watcher.ts", "index.ts",
  "sessions/context.ts", "shared/paths.ts", "teams/starter-teams.ts",
];

const withoutComments = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/[^\n]*/g, "$1");

const sources: Array<[file: string, code: string]> = fs.readdirSync(SRC, { recursive: true })
  .map((file) => String(file).split(path.sep).join("/"))
  .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts") && !file.includes("__tests__"))
  .sort()
  .map((file) => [file, withoutComments(fs.readFileSync(path.join(SRC, file), "utf-8"))]);

/** The text between a call's parentheses, `rest` starting at the opening one. */
function argumentsOf(rest: string): string {
  let depth = 0;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "(") depth++;
    else if (rest[i] === ")" && --depth === 0) return rest.slice(1, i);
  }
  return rest;
}

interface Found { unnamed: Record<string, number>; handedOn: Record<string, number> }

function scanCalls(): Found {
  const found: Found = { unnamed: {}, handedOn: {} };
  const names = new RegExp(`\\b(${WRITE_FUNCTIONS.join("|")})\\b`, "g");
  for (const [file, code] of sources) {
    const body = code.replace(/^(import|export)\s[^;]*?from\s[^;]*;/gm, "");
    for (const match of body.matchAll(names)) {
      if (/function\s+$/.test(body.slice(Math.max(0, match.index - 20), match.index))) continue;
      const rest = body.slice(match.index + match[0].length);
      const key = `${file} ${match[1]}`;
      if (!rest.startsWith("(")) found.handedOn[key] = (found.handedOn[key] ?? 0) + 1;
      else if (!/writers/i.test(argumentsOf(rest))) found.unnamed[key] = (found.unnamed[key] ?? 0) + 1;
    }
  }
  return found;
}

function scanSql(): Record<string, number> {
  const found: Record<string, number> = {};
  for (const [file, code] of sources) {
    for (const match of code.matchAll(/\b(INSERT(?: OR \w+)? INTO|REPLACE INTO|UPDATE(?: OR \w+)?)\s+(work_items|work_item_comments|projects|calendar_series)\b/gi)) {
      const assigned = code.slice(match.index, match.index + 700).split(/\bWHERE\b/i)[0]!;
      // An update that names its columns and none of them holds words writes none; one built from parts may.
      if (/^update/i.test(match[1]!) && !assigned.includes("${") && !/\b(title|body|name|description|template)\b/i.test(assigned)) continue;
      found[file] = (found[file] ?? 0) + 1;
    }
  }
  return found;
}

describe("every place that writes a text which can start or steer an agent", () => {
  const calls = scanCalls();

  it("is a known one, where the text is written by SQL", () => {
    expect(scanSql()).toEqual(Object.fromEntries(Object.entries(SQL_WRITES).map(([file, { count }]) => [file, count])));
    for (const [file, { records }] of Object.entries(SQL_WRITES)) {
      if (records) expect(sources.find(([name]) => name === file)![1], file).toContain("recordText(");
    }
  });

  it("names its writers when it calls a function that writes one, or says why not", () => {
    expect(calls.unnamed).toEqual(Object.fromEntries(Object.entries(UNNAMED).map(([key, [count]]) => [key, count])));
    expect(calls.handedOn).toEqual(HANDED_ON);
  });

  it("is a known one, where the text is in cron/jobs.json", () => {
    expect(sources.filter(([, code]) => /jobs\.json|\bCRON_JOBS\b/.test(code)).map(([file]) => file)).toEqual(NAMES_JOBS_FILE);
  });
});
