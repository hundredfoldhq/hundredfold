import type { CallDetail, CallSummary } from "../apps/webhook-store.js";

/** `hundredfold app <id> webhooks` (contract §8): the addresses, rotating one, and a webhook's calls. */

export interface WebhooksCommand {
  id: string;
  args: string[];
  out: (text: string) => void;
  request: (method: string, tail: string) => Promise<{ status: number; body: any }>;
}

interface Wanted {
  json: boolean;
  rotate?: string;
  history?: string;
}

const USAGE = "webhooks takes --rotate <name> or --history <name>, and --json";

function parse(args: string[]): Wanted {
  const wanted: Wanted = { json: false };
  for (let at = 0; at < args.length; at++) {
    const flag = args[at];
    if (flag === "--json") wanted.json = true;
    else if ((flag === "--rotate" || flag === "--history") && args[at + 1] !== undefined) wanted[flag === "--rotate" ? "rotate" : "history"] = args[++at]!;
    else throw new Error(USAGE);
  }
  if (wanted.rotate !== undefined && wanted.history !== undefined) throw new Error(USAGE);
  return wanted;
}

/** The body of a good reply; a 404 names what was asked for. */
async function read(command: WebhooksCommand, method: string, tail: string, missing: string): Promise<any> {
  const { status, body } = await command.request(method, tail);
  if (status === 200) return body;
  const reason = status === 404 ? missing : (typeof body?.error === "string" ? body.error : `the gateway answered ${status}`);
  throw new Error(`${command.id} webhooks: ${reason}`);
}

const installedOr = (command: WebhooksCommand) => `no app "${command.id}" is installed`;

const namedOr = (command: WebhooksCommand, name: string) => `${command.id} has no webhook "${name}"`;

const base = (name: string) => `/webhooks/${encodeURIComponent(name)}`;

async function list(command: WebhooksCommand, json: boolean): Promise<void> {
  const rows = (await read(command, "GET", "/webhooks", installedOr(command))) as Array<{ name: string; help?: string; url: string }>;
  if (json) return command.out(JSON.stringify(rows, null, 2));
  if (rows.length > 0) return command.out(rows.map((row) => [row.name, row.url, row.help].filter(Boolean).join("  ")).join("\n"));
  const app = await read(command, "GET", "", installedOr(command));
  command.out(app.status === "error" ? `no webhooks: the app does not load (${String(app.error).replace(/\s*\n\s*/g, " ")})` : "no webhooks");
}

async function rotate(command: WebhooksCommand, name: string, json: boolean): Promise<void> {
  const row = await read(command, "POST", `${base(name)}/rotate`, namedOr(command, name));
  command.out(json ? JSON.stringify(row, null, 2) : `${row.name}  ${row.url}\nthe old address no longer works`);
}

const line = (call: CallSummary) => [new Date(call.at).toISOString(), call.method, call.status, `${call.durationMs}ms`, call.id, call.error?.replace(/\s*\n\s*/g, " ")].filter(Boolean).join("  ");

/** With `--json`, each call whole: its headers, query and body. */
async function history(command: WebhooksCommand, name: string, json: boolean): Promise<void> {
  const calls = (await read(command, "GET", `${base(name)}/calls`, namedOr(command, name))) as CallSummary[];
  if (!json) return command.out(calls.length > 0 ? calls.map(line).join("\n") : "no calls yet");
  const whole: CallDetail[] = [];
  for (const call of calls) {
    const { status, body } = await command.request("GET", `${base(name)}/calls/${call.id}`);
    // Newer calls push the oldest out while these are read.
    if (status === 404) continue;
    if (status !== 200) throw new Error(`${command.id} webhooks: the gateway answered ${status}`);
    whole.push(body as CallDetail);
  }
  command.out(JSON.stringify(whole, null, 2));
}

export async function webhooks(command: WebhooksCommand): Promise<void> {
  const wanted = parse(command.args);
  if (wanted.rotate !== undefined) return rotate(command, wanted.rotate, wanted.json);
  if (wanted.history !== undefined) return history(command, wanted.history, wanted.json);
  return list(command, wanted.json);
}
