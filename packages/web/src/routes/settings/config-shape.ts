import type { NavigationOrder } from "@/lib/nav-order"
import type { EnginesConfig } from "./engines/chain-model"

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
    staleChat?: {
      enabled?: boolean
      tokenThreshold?: number
      staleAfterMinutes?: number
    }
  }
  connectors?: {
    slack?: {
      appToken?: string
      botToken?: string
      shareSessionInChannel?: boolean
      allowFrom?: string | string[]
      ignoreOldMessagesOnBoot?: boolean
    }
    discord?: {
      botToken?: string
      allowFrom?: string | string[]
      guildId?: string
      channelId?: string
    }
    telegram?: {
      botToken?: string
      allowFrom?: number[]
      ignoreOldMessagesOnBoot?: boolean
    }
    whatsapp?: {
      authDir?: string
      allowFrom?: string[]
    }
    web?: Record<string, never>
    instances?: Array<{
      id: string
      type: "discord" | "slack" | "whatsapp" | "telegram"
      employee?: string
      botToken?: string
      allowFrom?: string | string[]
      guildId?: string
      channelId?: string
      appToken?: string
      authDir?: string
      ignoreOldMessagesOnBoot?: boolean
      [key: string]: unknown
    }>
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
  portal?: {
    companyName?: string
    companyPrefix?: string
    portalName?: string
    operatorName?: string
  }
  [key: string]: unknown
}

