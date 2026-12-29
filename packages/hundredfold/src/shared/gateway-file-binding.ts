import fs from "node:fs";
import { parseConfigYaml } from "./config-yaml.js";

/** The gateway keys HUNDREDFOLD_HOST/HUNDREDFOLD_PORT may name. */
export interface GatewayBinding {
  host?: string;
  port?: number;
}

/**
 * The binding the config.yaml at `configPath` records, ignoring the environment. Only well-typed
 * values are returned, so a hand-broken file cannot be written back verbatim.
 *
 * Apart from config.ts because the instance directory reads it for every home, and config.ts
 * cannot be imported there: it loads paths.ts, which loads the directory.
 */
export function readGatewayFileBinding(configPath: string): GatewayBinding {
  try {
    const parsed = parseConfigYaml(fs.readFileSync(configPath, "utf-8")) as { gateway?: unknown } | null;
    const gateway = parsed?.gateway;
    if (!gateway || typeof gateway !== "object" || Array.isArray(gateway)) return {};
    const { host, port } = gateway as { host?: unknown; port?: unknown };
    return {
      ...(typeof host === "string" && host.trim() ? { host } : {}),
      ...(typeof port === "number" && Number.isInteger(port) ? { port } : {}),
    };
  } catch {
    return {};
  }
}
