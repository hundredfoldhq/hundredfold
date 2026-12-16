import type { Config } from "../../config-shape"
import type { InstanceLimits } from "./run-limits"

/** The gateway's own default (data-model.md, "Configuration"). The other two come with what is used of them. */
const DEFAULT_CONCURRENCY = 2

const PATHS = {
  runsPerDay: ["calendar", "maxRunsPerUserPerDay"],
  monthlyUsd: ["calendar", "runs", "monthlyUsdPerUser"],
  concurrency: ["calendar", "runs", "concurrency"],
  allowUnpricedModels: ["calendar", "runs", "allowUnpricedModels"],
} as const

/** The instance's run limits, kept in config.yaml with the rest of the gateway's settings. */
export function instanceLimits(config: Config, update: (path: string[], value: unknown) => void): InstanceLimits {
  return {
    runsPerDay: config.calendar?.maxRunsPerUserPerDay,
    monthlyUsd: config.calendar?.runs?.monthlyUsdPerUser,
    concurrency: config.calendar?.runs?.concurrency ?? DEFAULT_CONCURRENCY,
    allowUnpricedModels: config.calendar?.runs?.allowUnpricedModels === true,
    onChange: (change) => {
      for (const key of Object.keys(change) as (keyof typeof change)[]) update([...PATHS[key]], change[key])
    },
  }
}
