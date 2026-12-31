import { Waveform } from '@/components/ui/icon'

/** On the chat list: this chat is in voice mode now. */
export function VoiceRowMark() {
  return (
    <span data-voice-row-mark role="img" aria-label="In voice mode" title="In voice mode" className="flex shrink-0 text-[var(--accent)]">
      <Waveform className="size-4" aria-hidden />
    </span>
  )
}
