import { useState } from "react"
import type { Config, ConnectorInstance } from "./config-shape"

/** What goes out for a document, and what to note once the gateway has written it. */
export interface Outgoing {
  document: Config
  written: () => void
}

function withInstances(config: Config, instances: ConnectorInstance[]): Config {
  return { ...config, connectors: { ...config.connectors, instances } }
}

/**
 * Which connector instance is which, through renames and removals. Each one carries
 * a key that only the page knows, and every save says under which id the gateway
 * holds it (`storedId`, null for a new one). That is how a renamed instance keeps
 * its own token, which the page only ever sees as "***", and never takes another's.
 */
function createIdentity() {
  let next = 0
  const storedIds = new Map<number, string | undefined>()
  /** Null, never left out, for a card stored under no id: the id it is given must not count as its old one. */
  const storedIdOf = (pageKey: number) => storedIds.get(pageKey) ?? null

  return {
    newKey: () => next++,

    /** Key the instances just read, and remember what each is stored as. */
    adopt(config: Config): Config {
      const instances = config.connectors?.instances
      if (!instances) return config
      return withInstances(config, instances.map((instance) => {
        const pageKey = next++
        storedIds.set(pageKey, instance.id)
        return { ...instance, pageKey }
      }))
    },

    outgoing(config: Config): Outgoing {
      const instances = config.connectors?.instances
      if (!instances) return { document: config, written: () => {} }
      const sent = instances.map(({ pageKey, ...instance }) => ({ pageKey: pageKey!, instance: instance as ConnectorInstance }))
      return {
        document: withInstances(config, sent.map(({ pageKey, instance }) => ({
          ...instance,
          storedId: storedIdOf(pageKey),
        }))),
        written: () => sent.forEach(({ pageKey, instance }) => storedIds.set(pageKey, instance.id)),
      }
    },
  }
}

export function useInstanceIdentity() {
  return useState(createIdentity)[0]
}
