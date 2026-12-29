import fs from "node:fs/promises";
import path from "node:path";
import { logger } from "./logger.js";
import { localOpencodeVersion } from "./opencode-bin-version.js";
import { MODEL_LINE, parseRecord } from "./opencode-model-records.js";
import { askServer, type ServerRead } from "./opencode-private-server.js";

/**
 * The model the installed opencode uses when nobody names one.
 *
 * `opencode models` lists what is reachable, by name: its first entry is not a
 * default, and on a fresh home may be a model that has since been retired (the
 * first run lists the catalogue bundled in the binary). So opencode is asked,
 * through a private server that is stopped once it has answered:
 *
 * - 1.x: the three reads its own rule is made of (`Provider.defaultModel`, read
 *   on 1.19.6): the configured `model`; else the newest entry of the recent
 *   models its TUI keeps that is still served; else the first provider (of those
 *   the config names, when it names any) and that provider's own default.
 * - 2.x: `/api/model/default`, once it names the configured `model` or has settled.
 *   The server answers before it has loaded its catalogue: on 2.6.7 with null,
 *   then a built-in choice, then the real one, about a second apart. (`opencode
 *   api model.default --standalone` prints whichever comes first.)
 */

/** Long enough for an instance to boot on a small host, and no longer: the catalogue waits for this answer. */
const DEFAULT_MODEL_TIMEOUT_MS = 20_000;
/** How long 2.x's default must stand unchanged to be taken as settled. */
const SETTLE_MS = 2_000;
const POLL_MS = 200;
type Json = Record<string, unknown>;

const asRecord = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {});
const asList = (value: unknown): Json[] => (Array.isArray(value) ? value : []).map(asRecord);
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const modelId = (provider: unknown, model: unknown): string | undefined => {
  if (typeof provider !== "string" || typeof model !== "string") return undefined;
  const id = `${provider}/${model}`;
  return MODEL_LINE.test(id) ? id : undefined;
};

/** opencode 1.x's rule, over what its server says. `recent` is its `model.json`. */
export function resolveV1Default(config: Json, catalogue: Json, recent: Json): string | undefined {
  if (typeof config.model === "string" && MODEL_LINE.test(config.model)) return config.model;
  const providers = asList(catalogue.providers);
  for (const entry of asList(recent.recent)) {
    const provider = providers.find((p) => p.id === entry.providerID);
    if (provider && typeof entry.modelID === "string" && Object.hasOwn(asRecord(provider.models), entry.modelID)) return modelId(entry.providerID, entry.modelID);
  }
  const configured = Object.keys(asRecord(config.provider));
  const first = providers.find((p) => configured.length === 0 || configured.includes(String(p.id)));
  return first && modelId(first.id, asRecord(catalogue.default)[String(first.id)]);
}

async function v1Default(read: ServerRead): Promise<string | undefined> {
  const [config, catalogue, paths] = (await Promise.all([read("/config"), read("/config/providers"), read("/path")])).map(asRecord);
  // Written by the TUI only: most homes a gateway runs on have none.
  const recent = typeof paths!.state === "string" ? await fs.readFile(path.join(paths!.state, "model.json"), "utf8").catch(() => "") : "";
  return resolveV1Default(config!, catalogue!, parseRecord(recent) ?? {});
}

/** The `model` of 2.x's configuration sources, the last of which wins. */
function v2Configured(sources: unknown): string | undefined {
  const models = asList(sources).map((source) => asRecord(source.info).model).map((model) => {
    if (typeof model === "string") return MODEL_LINE.test(model) ? model : undefined;
    return modelId(asRecord(model).providerID, asRecord(model).model);
  });
  return models.filter((model) => model !== undefined).at(-1);
}

/**
 * Polls until the answer is the configured model, or has stood for {@link SETTLE_MS}: a configured
 * model that is no longer served is passed over by opencode too. The server's time limit ends it, by failing the read.
 */
async function v2Settled(read: ServerRead, configured: string | undefined): Promise<string | undefined> {
  let model: string | undefined;
  for (let since = Date.now(); !model || Date.now() - since < SETTLE_MS; await sleep(POLL_MS)) {
    const data = asRecord(asRecord(await read("/api/model/default")).data);
    const now = modelId(data.providerID, data.id);
    if (now && now === configured) return now;
    if (now !== model) since = Date.now();
    model = now;
  }
  return model;
}

/** Out of time, the configured model is a better guess than the first of a list. */
async function v2Default(read: ServerRead): Promise<string | undefined> {
  const configured = v2Configured(await read("/api/config"));
  return await v2Settled(read, configured).catch((err: unknown) => {
    if (configured) return configured;
    throw err;
  });
}

/** What `bin` uses when no model is named, as `provider/model`, or undefined
 *  when it cannot say. Never rejects. `env` is the child's whole environment. */
export async function readOpencodeDefaultModel(bin: string, env: NodeJS.ProcessEnv = process.env, timeoutMs = DEFAULT_MODEL_TIMEOUT_MS): Promise<string | undefined> {
  try {
    const v2 = (await localOpencodeVersion(bin))?.startsWith("2.");
    const model = await askServer(bin, env, timeoutMs, v2 ? v2Default : v1Default);
    logger.info(`opencode default model: ${model ?? "none stated"}`);
    return model;
  } catch (err) {
    logger.warn(`opencode default model could not be read: ${err instanceof Error ? err.message : err}`);
    return undefined;
  }
}
