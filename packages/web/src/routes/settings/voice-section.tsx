import { Section } from "./shared"
import { VoiceNotices } from "./voice-notices"
import { VoiceSpeakerField } from "./voice-speaker-field"
import { VoiceSpeedField } from "./voice-speed-field"

interface VoiceSectionProps {
  onChange: (path: string[], value: unknown) => void
  /** `voice.tts`: what speaks, and how fast. */
  tts?: { provider?: unknown; baseUrl?: unknown; speed?: unknown }
  /** `voice.ming`: the Ming server's own settings. */
  ming?: { voice?: unknown }
  /** `voice.enabled`. */
  voiceModeOn?: boolean
}

/** The Voice settings section: the fields that shape voice mode. */
export function VoiceSection({ onChange, tts, ming, voiceModeOn }: VoiceSectionProps) {
  return (
    <Section title="Voice">
      <VoiceNotices />
      <VoiceSpeakerField tts={tts} ming={ming} onChange={onChange} />
      {/* Ming speaks at its own pace. */}
      {tts?.provider !== "ming" && <VoiceSpeedField speed={tts?.speed} voiceModeOn={voiceModeOn ?? false} onChange={onChange} />}
    </Section>
  )
}
