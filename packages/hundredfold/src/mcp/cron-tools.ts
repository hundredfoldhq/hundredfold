import { assertBoundCaller, gatewayGet, HundredfoldMcpToolError, type HundredfoldMcpTool } from "./toolkit.js";
import { summarizeCronRun } from "../cron/run-summary.js";
import { shownMissedSettings } from "../cron/job-flags.js";

const FILTER_CHAR_CAP = 256;
const CRON_RUN_LIMIT_DEFAULT = 10;
const CRON_RUN_LIMIT_MAX = 10;

function requireString(args: Record<string, unknown>, name: string): string {
  const v = args[name];
  const s = typeof v === "string" ? v.trim() : "";
  if (!s) throw new HundredfoldMcpToolError(`${name} is required and must be a non-empty string`);
  if (s.length > FILTER_CHAR_CAP) throw new HundredfoldMcpToolError(`${name} is too long (${s.length} chars, max ${FILTER_CHAR_CAP}) — shorten it and try again`);
  return s;
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.min(max, Math.max(min, n));
}

function asText(body: unknown, max = 800): string {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function gatewayFailure(what: string, status: number, body: unknown): HundredfoldMcpToolError {
  const rec = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const detail = typeof rec.error === "string" ? rec.error : asText(body);
  if (status === 400) return new HundredfoldMcpToolError(`${what} rejected (400): ${detail}`);
  if (status === 404) return new HundredfoldMcpToolError(`${what} failed (404): ${detail || "not found"}`);
  return new HundredfoldMcpToolError(`${what} failed (HTTP ${status}): ${detail}`);
}

/** A repeating Todo that starts an employee, as the gateway lists it to this reader: already narrowed to what it may read. */
function shapeSeries(row: Record<string, unknown>): Record<string, unknown> {
  const { id, title, owner, employee, board, rule, fixedTime, paused, nextAt } = row;
  return { id, title, owner, employee, board, rule, fixedTime: fixedTime ?? null, paused: paused === true, nextAt: nextAt ?? null };
}

function shapeCronJob(job: Record<string, unknown>): Record<string, unknown> {
  return {
    id: job.id,
    name: job.name,
    schedule: job.schedule,
    enabled: job.enabled !== false,
    employee: job.employee ?? null,
    engine: job.engine ?? null,
    timezone: job.timezone ?? null,
    // A built-in gateway action (e.g. "board-walk") runs instead of a prompt.
    action: job.action ?? null,
    ...(typeof job.todo === "boolean" ? { todo: job.todo } : {}),
    ...shownMissedSettings(job),
    ...(typeof job.problem === "string" ? { problem: job.problem } : {}),
    // Already scrubbed server-side by the gateway read tier (cron-api.ts).
    lastRun: job.lastRun ?? null,
  };
}

/**
 * The repeating Todos that start an employee, which are not cron jobs but run the same errands. The gateway narrows them to what
 * this caller may read. If they cannot be read the jobs are still listed, and the reply says so rather than showing none.
 */
async function repeatingTodos(ctx: Parameters<typeof gatewayGet>[0]): Promise<{ series: Array<Record<string, unknown>>; seriesUnread: boolean }> {
  try {
    const listed = await gatewayGet(ctx, "/api/cron/series");
    const rows = listed.status < 400 && listed.body && typeof listed.body === "object" ? (listed.body as { series?: unknown }).series : undefined;
    return Array.isArray(rows)
      ? { series: rows.map((row) => shapeSeries(row as Record<string, unknown>)), seriesUnread: false }
      : { series: [], seriesUnread: true };
  } catch {
    return { series: [], seriesUnread: true };
  }
}

export function buildCronTools(): HundredfoldMcpTool[] {
  const list: HundredfoldMcpTool = {
    name: "list_cron_jobs",
    description: "List cron jobs.",
    inputSchema: { type: "object", properties: {} },
    handler: async (_args, ctx) => {
      assertBoundCaller(ctx);
      const { status, body } = await gatewayGet(ctx, "/api/cron");
      if (status >= 400) throw gatewayFailure("listing cron jobs", status, body);
      const cronJobs = Array.isArray(body) ? body.map((j) => shapeCronJob(j as Record<string, unknown>)) : [];
      const { series, seriesUnread } = await repeatingTodos(ctx);
      return {
        cronJobs,
        ...(series.length > 0 ? { series } : {}),
        ...(seriesUnread ? { seriesUnread: "The repeating Todos that start an agent could not be read, so none are shown here." } : {}),
        hint: cronJobs.length ? "Next: get_cron_run_history { id }." : "No cron jobs configured.",
      };
    },
  };

  const history: HundredfoldMcpTool = {
    name: "get_cron_run_history",
    description: "Read safe cron run history.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        limit: { type: "number" },
      },
      required: ["id"],
    },
    handler: async (args, ctx) => {
      assertBoundCaller(ctx);
      const id = requireString(args, "id");
      const limit = clampInt(args.limit, CRON_RUN_LIMIT_DEFAULT, 1, CRON_RUN_LIMIT_MAX);
      const { status, body } = await gatewayGet(ctx, `/api/cron/${encodeURIComponent(id)}/runs?limit=${limit}`);
      if (status >= 400) throw gatewayFailure(`reading cron run history for "${id}"`, status, body);
      const runs = Array.isArray(body) ? body.map(summarizeCronRun) : [];
      return {
        id,
        runs,
        hint: runs.length ? "Next: read_session or get_work_item from linked ids." : "No recorded runs.",
      };
    },
  };

  return [list, history];
}
