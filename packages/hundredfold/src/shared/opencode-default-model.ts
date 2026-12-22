import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { logger } from "./logger.js";
import { localOpencodeVersion } from "./opencode-bin-version.js";
import { MODEL_LINE, parseRecord } from "./opencode-model-records.js";

/**
 * The model the installed opencode uses when nobody names one.
 *
 * `opencode models` lists what is reachable, by name: its first entry is not a
 * default, and on a fresh home may be a model that has since been retired (the
 * first run lists the catalogue bundled in the binary). So opencode is asked:
 *
 * - 2.x answers outright, with `opencode api model.default --standalone`.
 * - 1.x has no command that says it, so a private server is started for the
 *   three reads its own rule is made of (`Provider.defaultModel`, read on
 *   1.19.6): the configured `model`; else the newest entry of the recent models
 *   its TUI keeps that is still served; else the first provider (of those the
 *   config names, when it names any) and that provider's own default.
 */

/** Long enough for an instance to boot on a small host, and no longer: the catalogue waits for this answer. */
const DEFAULT_MODEL_TIMEOUT_MS = 20_000;

type Json = Record<string, unknown>;

const asRecord = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {});

const modelId = (provider: unknown, model: unknown): string | undefined => {
  if (typeof provider !== "string" || typeof model !== "string") return undefined;
  const id = `${provider}/${model}`;
  return MODEL_LINE.test(id) ? id : undefined;
};

/** opencode 1.x's rule, over what its server says. `recent` is its `model.json`. */
export function resolveV1Default(config: Json, catalogue: Json, recent: Json): string | undefined {
  if (typeof config.model === "string" && MODEL_LINE.test(config.model)) return config.model;
  const providers = (Array.isArray(catalogue.providers) ? catalogue.providers : []).map(asRecord);
  for (const entry of (Array.isArray(recent.recent) ? recent.recent : []).map(asRecord)) {
    const provider = providers.find((p) => p.id === entry.providerID);
    if (provider && typeof entry.modelID === "string" && Object.hasOwn(asRecord(provider.models), entry.modelID)) return modelId(entry.providerID, entry.modelID);
  }
  const configured = Object.keys(asRecord(config.provider));
  const first = providers.find((p) => configured.length === 0 || configured.includes(String(p.id)));
  return first && modelId(first.id, asRecord(catalogue.default)[String(first.id)]);
}

/** The address a 1.x `serve` prints once it listens; rejects when it exits first or the time is up. */
function listeningUrl(server: ChildProcess, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    let printed = "";
    server.stdout?.on("data", (chunk: Buffer) => {
      printed += chunk.toString();
      const url = /listening on (http:\/\/\S+)\s/.exec(printed)?.[1];
      if (url) resolve(url);
    });
    server.once("error", reject);
    server.once("close", (code) => reject(new Error(`opencode serve exited with code ${code}`)));
    signal.addEventListener("abort", () => reject(new Error("opencode serve did not answer in time")), { once: true });
  });
}

function stopServer(server: ChildProcess): void {
  if (server.exitCode !== null || server.signalCode !== null) return;
  server.kill("SIGTERM");
  const kill = setTimeout(() => server.kill("SIGKILL"), 1000);
  kill.unref();
  server.once("close", () => clearTimeout(kill));
}

async function v1Default(bin: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<string | undefined> {
  const password = randomBytes(24).toString("hex");
  const signal = AbortSignal.timeout(timeoutMs);
  const server = spawn(bin, ["serve", "--hostname", "127.0.0.1", "--port", "0"], {
    stdio: ["ignore", "pipe", "ignore"],
    env: { ...env, OPENCODE_SERVER_USERNAME: "opencode", OPENCODE_SERVER_PASSWORD: password },
  });
  try {
    const url = await listeningUrl(server, signal);
    const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
    const read = async (route: string): Promise<Json> => {
      const res = await fetch(url + route, { headers: { authorization }, signal });
      if (!res.ok) throw new Error(`GET ${route} answered ${res.status}`);
      return asRecord(await res.json());
    };
    const [config, catalogue, paths] = await Promise.all([read("/config"), read("/config/providers"), read("/path")]);
    // Written by the TUI only: most homes a gateway runs on have none.
    const recent = typeof paths.state === "string" ? await fs.readFile(path.join(paths.state, "model.json"), "utf8").catch(() => "") : "";
    return resolveV1Default(config, catalogue, parseRecord(recent) ?? {});
  } finally {
    stopServer(server);
  }
}

function v2Default(bin: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    execFile(bin, ["api", "model.default", "--standalone"], { env, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err) return reject(err);
      const model = asRecord(parseRecord(stdout.trim())?.data);
      resolve(modelId(model.providerID, model.id));
    });
  });
}

/** What `bin` uses when no model is named, as `provider/model`, or undefined
 *  when it cannot say. Never rejects. `env` is the child's whole environment;
 *  absent, it inherits the gateway's. */
export async function readOpencodeDefaultModel(bin: string, env?: Record<string, string>, timeoutMs = DEFAULT_MODEL_TIMEOUT_MS): Promise<string | undefined> {
  try {
    const v2 = (await localOpencodeVersion(bin))?.startsWith("2.");
    const model = await (v2 ? v2Default : v1Default)(bin, env ?? process.env, timeoutMs);
    logger.info(`opencode default model: ${model ?? "none stated"}`);
    return model;
  } catch (err) {
    logger.warn(`opencode default model could not be read: ${err instanceof Error ? err.message : err}`);
    return undefined;
  }
}
