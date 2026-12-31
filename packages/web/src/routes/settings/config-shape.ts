import type { WorkGrantsConfig } from "./work/values"
import type { NavigationOrder } from "@/lib/nav-order"
import type { PortalConfig } from "@/lib/api-config"
import type { EnginesConfig } from "./engines/chain-model"

/** One of `connectors.instances`. `null` in a field asks the gateway to delete it. */
export interface ConnectorInstance {
  id: string
  type: "discord" | "slack" | "whatsapp" | "telegram"
  employee?: string | null
  botToken?: string | null
  allowFrom?: string | string[] | number[]
  /** The operator's own account id on this app. */
  operatorId?: string | number | null
  guildId?: string | null
  channelId?: string | null
  appToken?: string | null
  authDir?: string | null
  ignoreOldMessagesOnBoot?: boolean
  /** The page's own key for the card. Never sent. */
  pageKey?: number
  /** Sent with a save and never written: see `useInstanceIdentity`. */
  storedId?: string | null
  [key: string]: unknown
}

/**
 * config.yaml as this page edits it.
 *
 * Partial all the way down on purpose: the page PUTs the whole document back and
 * the gateway keeps every key the body omits, so a field this type does not name
 * still survives a save. The index signature is what makes that true rather than
 * merely hoped for.
 */
export interface Config {
  gateway?: { port?: number; host?: string }
  engines?: EnginesConfig
  navigation?: NavigationOrder
  sessions?: {
    interruptOnNewMessage?: boolean
    archiveOnDone?: boolean
    rateLimitStrategy?: "wait" | "fallback" | null
    fallbackEngine?: string | null
  }
  connectors?: {
    slack?: {
      operatorId?: string | number | null
      appToken?: string | null
      botToken?: string | null
      allowFrom?: string | string[]
      ignoreOldMessagesOnBoot?: boolean
    }
    discord?: {
      operatorId?: string | number | null
      botToken?: string | null
      allowFrom?: string | string[]
      guildId?: string | null
      channelId?: string | null
    }
    telegram?: {
      operatorId?: string | number | null
      botToken?: string | null
      allowFrom?: number[]
      ignoreOldMessagesOnBoot?: boolean
    }
    whatsapp?: {
      operatorId?: string | number | null
      authDir?: string | null
      allowFrom?: string[]
    }
    web?: Record<string, never>
    instances?: ConnectorInstance[]
  }
  logging?: {
    level?: string
    stdout?: boolean
    file?: boolean
  }
  models?: Record<string, {
    default?: string
    effortMechanism?: string
    hidden?: string[]
    models: Array<{
      id: string
      label?: string
      supportsEffort?: boolean
      effortLevels?: string[]
      contextWindow?: number
    }>
  }>
  cron?: {
    defaultDelivery?: { connector?: string; channel?: string }
  }
  /** Voice mode. Only the speaking rate, the style prompt and the cue settings have controls here; the rest is edited in the file and survives a save. */
  voice?: {
    enabled?: boolean
    stylePrompt?: string
    tts?: { speed?: number; [key: string]: unknown }
    cues?: { enabled?: boolean; volume?: number }
    [key: string]: unknown
  }
  calendar?: {
    google?: { clientId?: string; clientSecret?: string }
    maxRunsPerUserPerDay?: number
    runs?: { monthlyUsdPerUser?: number | null; concurrency?: number; allowUnpricedModels?: boolean; [key: string]: unknown }
  }
  workGrants?: WorkGrantsConfig
  portal?: PortalConfig
  [key: string]: unknown
}

