import { FieldRow, SettingsSelect } from "./shared"

/** The voices the Ming server offers (`MING_VOICES` in the gateway's voice config). */
const MING_VOICES = [
  { value: "US_Emma", label: "Emma (American)" },
  { value: "UK_George", label: "George (British)" },
  { value: "UK_Charlotte", label: "Charlotte (British)" },
]

/**
 * What speaks in voice mode (`voice.tts.provider`): Ming, or what the rest of `voice.tts` sets up, which is a speech
 * server of your own when it has an address and Kokoro when it does not. Ming's settings are apart, in `voice.ming`,
 * so choosing one keeps the other's.
 */
export function VoiceSpeakerField({
  tts,
  ming,
  onChange,
}: {
  tts: { provider?: unknown; baseUrl?: unknown } | undefined
  ming: { voice?: unknown } | undefined
  onChange: (path: string[], value: unknown) => void
}) {
  const other = tts?.baseUrl ? "openai-compatible" : "local"
  const speaksMing = tts?.provider === "ming"
  return (
    <>
      <FieldRow label="Speaks with" hint={speaksMing ? "Needs the Ming server running on a machine with an NVIDIA graphics card." : undefined}>
        <SettingsSelect
          ariaLabel="What speaks in voice mode"
          value={speaksMing ? "ming" : other}
          onChange={(value) => onChange(["voice", "tts", "provider"], value)}
          options={[
            { value: other, label: other === "local" ? "Kokoro" : "Your own speech server" },
            { value: "ming", label: "Ming (more expressive)" },
          ]}
        />
      </FieldRow>
      {speaksMing && (
        <FieldRow label="Ming voice">
          <SettingsSelect
            ariaLabel="Ming voice"
            value={typeof ming?.voice === "string" ? ming.voice : MING_VOICES[0].value}
            onChange={(value) => onChange(["voice", "ming", "voice"], value)}
            options={MING_VOICES}
          />
        </FieldRow>
      )}
    </>
  )
}
