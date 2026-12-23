import { useEffect, useState } from "react"
import { Check } from "@/components/ui/icon"
import { api } from "@/lib/api"

export interface WhatsAppState {
  /** Missing while the gateway runs no connector under this id. */
  status?: "running" | "stopped" | "error" | "qr_pending"
  qr?: string | null
}

const POLL_MS = 10_000

/** The live state of each WhatsApp connector id, with the QR code of one waiting to be linked. */
export function useWhatsAppStates(ids: string[]): Record<string, WhatsAppState> {
  const [states, setStates] = useState<Record<string, WhatsAppState>>({})
  const key = JSON.stringify(ids)

  useEffect(() => {
    const wanted = JSON.parse(key) as string[]
    if (wanted.length === 0) return
    let cancelled = false

    async function check() {
      try {
        const connectors = await api.getConnectors()
        const entries = await Promise.all(wanted.map(async (id): Promise<[string, WhatsAppState]> => {
          const status = connectors.find((entry) => entry.name === "whatsapp" && entry.instanceId === id)?.status
          if (status !== "qr_pending") return [id, { status }]
          return [id, { status, qr: (await api.getConnectorQr(id)).qr }]
        }))
        if (!cancelled) setStates(Object.fromEntries(entries))
      } catch {
        // Non-fatal: the last state stands until the next poll.
      }
    }

    void check()
    const interval = setInterval(() => { void check() }, POLL_MS)
    return () => {
      cancelled = true
      clearInterval(interval)
    }
  }, [key])

  return states
}

const LINE = "pb-[var(--space-3)] text-[length:var(--text-caption1)] font-semibold"

/** One WhatsApp connector's connection, or its QR code while it waits to be linked. */
export function WhatsAppStatus({ id, state }: { id: string; state: WhatsAppState | undefined }) {
  // Nothing is said until the gateway has answered.
  if (!state) return null

  if (state.status === "running") {
    return (
      <div className={`flex items-center gap-[var(--space-1)] text-[var(--success-soft-foreground)] ${LINE}`}>
        <Check size={14} aria-hidden />
        Connected
      </div>
    )
  }

  if (state.status === "qr_pending" && state.qr) {
    return (
      <div className="flex flex-col items-center gap-[var(--space-2)] border-t border-[var(--separator)] py-[var(--space-4)]">
        <div className="text-[length:var(--text-caption1)] font-semibold text-[var(--text-secondary)]">
          Scan with WhatsApp to connect
        </div>
        <img
          src={state.qr}
          alt={`WhatsApp QR Code for ${id}`}
          // A QR code scans dark on light, so its plate is the light theme's surface in either theme.
          data-theme="light"
          className="h-[200px] w-[200px] rounded-[var(--radius-md)] bg-surface p-[var(--space-2)] shadow-surface"
        />
        <div className="text-[length:var(--text-caption2)] text-[var(--text-tertiary)]">
          Open WhatsApp → Linked Devices → Link a Device
        </div>
      </div>
    )
  }

  return (
    <div className={`text-[var(--text-tertiary)] ${LINE}`}>
      {state.status === "qr_pending"
        ? "Waiting for a QR code…"
        : state.status
          ? "Not connected"
          : "Not started — reload connectors to start it"}
    </div>
  )
}
