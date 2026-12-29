import { useEffect, useState } from "react"
import { api } from "@/lib/api"
import { parseVoiceConfig } from "@/lib/voice/config"

/** What the gateway says is wrong with the voice config as it runs: speaking switched off, or a listening model going away. */
export function VoiceNotices() {
  const [notices, setNotices] = useState<string[]>([])

  useEffect(() => {
    let cancelled = false
    const read = async () => parseVoiceConfig(await api.getVoiceConfig())
    void read().then(
      (config) => {
        if (cancelled || !config.enabled) return
        setNotices([config.speakingOff, config.listeningWarning].filter((notice): notice is string => !!notice))
      },
      // No answer: the settings below still work, and voice mode itself says why.
      () => undefined,
    )
    return () => { cancelled = true }
  }, [])

  return notices.map((notice) => (
    <div
      key={notice}
      role="status"
      className="mt-[var(--space-3)] rounded-[var(--radius-md)] border border-[var(--system-orange)] p-[var(--space-3)] text-[length:var(--text-footnote)] text-[var(--text-primary)] break-words"
    >
      {notice}
    </div>
  ))
}
