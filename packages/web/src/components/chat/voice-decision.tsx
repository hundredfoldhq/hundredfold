import { useEffect, useState } from 'react'
import type { VoiceDecisionChoice } from '@hundredfold/gateway-events'
import type { VoiceDecisionUi } from '@/lib/voice/state'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Check, Clock, X } from '@/components/ui/icon'
import type { UseVoice } from './use-voice'

/* A decision the session asked, being answered by voice, above the composer.
 *
 * The gateway owns the whole exchange (it reads the options, matches what is said and asks for a yes); this only
 * shows where it stands. While the choice awaits its confirmation it offers Yes, No and "Cancel, decide later": a
 * tap is sent as a `decision_reply`, which the gateway handles exactly as the spoken word. Nothing here answers
 * anything by itself, and a controller that cannot send a reply (the mobile shell's) shows the words to say instead.
 *
 * State is always a word and an icon, never a colour alone. Hero tokens and the shared primitives only. */

/** How long an answered or withdrawn decision stays on screen. */
export const RESOLVED_VISIBLE_MS = 10_000

/** How a choice reads on every surface: "2 · <label>", or the operator's own words quoted. */
export function choiceText(choice: VoiceDecisionChoice | null): string {
  if (!choice) return ''
  return choice.option !== null ? `${choice.option} · ${choice.label ?? ''}` : `“${choice.text ?? ''}”`
}

export function whoText(by: string | null): string {
  return !by || by === 'operator' ? 'you' : by
}

const BUTTON = 'min-h-11 min-w-11 w-full sm:w-auto'

function Header({ decision }: { decision: VoiceDecisionUi }) {
  switch (decision.phase) {
    case 'listening': return <Badge variant="warning"><Clock aria-hidden size={12} />Listening for your answer</Badge>
    case 'confirm': return <Badge variant="warning"><Clock aria-hidden size={12} />Waiting for your yes</Badge>
    case 'answered': return <Badge variant="success"><Check aria-hidden size={12} />Answered</Badge>
    case 'withdrawn': return <Badge variant="default"><X aria-hidden size={12} />Withdrawn</Badge>
  }
}

function Confirmation({ decision, reply }: { decision: VoiceDecisionUi; reply: ((r: 'yes' | 'no' | 'cancel') => void) | null }) {
  return (
    <>
      <p data-voice-decision-choice className="text-[length:var(--text-body)] font-[var(--weight-semibold)] leading-[1.375rem] text-[var(--text-primary)] [overflow-wrap:anywhere]">
        Send: {choiceText(decision.choice)}?
      </p>
      {reply ? (
        <div className="grid grid-cols-2 gap-[var(--space-2)] sm:flex sm:flex-wrap">
          <Button type="button" variant="default" className={BUTTON} data-testid="voice-decision-yes" onClick={() => reply('yes')}>Yes</Button>
          <Button type="button" variant="secondary" className={BUTTON} data-testid="voice-decision-no" onClick={() => reply('no')}>No</Button>
          <Button type="button" variant="secondary" className={`${BUTTON} col-span-2 sm:col-span-1`} data-testid="voice-decision-cancel" onClick={() => reply('cancel')}>Cancel, decide later</Button>
        </div>
      ) : (
        <p className="text-[length:var(--text-footnote)] leading-[1.35] text-[var(--text-secondary)]">Say yes to send it, no to hear the options again, or cancel.</p>
      )}
    </>
  )
}

function Body({ decision, reply }: { decision: VoiceDecisionUi; reply: ((r: 'yes' | 'no' | 'cancel') => void) | null }) {
  switch (decision.phase) {
    case 'listening':
      return <p className="text-[length:var(--text-footnote)] leading-[1.35] text-[var(--text-secondary)]">Say an option number or its name, or say “read the options”.</p>
    case 'confirm':
      return <Confirmation decision={decision} reply={reply} />
    case 'answered':
      return (
        <p data-voice-decision-result className="text-[length:var(--text-subheadline)] leading-5 text-[var(--text-primary)] [overflow-wrap:anywhere]">
          <strong className="font-[var(--weight-semibold)]">Answered{decision.choice ? `: ${choiceText(decision.choice)}` : ''}</strong>, by {whoText(decision.by)}
        </p>
      )
    case 'withdrawn':
      return <p data-voice-decision-result className="text-[length:var(--text-subheadline)] leading-5 text-[var(--text-primary)]"><strong className="font-[var(--weight-semibold)]">Withdrawn by the agent</strong></p>
  }
}

/** An answered or withdrawn decision is shown for a while and then hidden; a new decision shows at once. */
function useVisible(decision: VoiceDecisionUi | null): boolean {
  const [hidden, setHidden] = useState<string | null>(null)
  const resolved = decision !== null && (decision.phase === 'answered' || decision.phase === 'withdrawn')
  const id = decision?.decisionId ?? null
  const phase = decision?.phase ?? null
  useEffect(() => {
    if (!resolved || id === null) return
    const timer = setTimeout(() => setHidden(`${id}:${phase}`), RESOLVED_VISIBLE_MS)
    return () => clearTimeout(timer)
  }, [resolved, id, phase])
  return decision !== null && hidden !== `${id}:${phase}`
}

export function VoiceDecision({ voice }: { voice: UseVoice }) {
  const decision = voice.state.decision
  const visible = useVisible(decision)
  if (!voice.enabled || !decision || !visible) return null
  const send = voice.controller?.decisionReply?.bind(voice.controller)
  const reply = send ? (answer: 'yes' | 'no' | 'cancel') => send(decision.decisionId, answer) : null
  return (
    <section
      data-voice-decision
      data-phase={decision.phase}
      aria-label="Decision by voice"
      className="relative z-[12] mb-[var(--composer-overlap,0px)] shrink-0"
    >
      <div className="mx-auto w-full max-w-[var(--chat-measure)] px-3 py-[var(--space-2)] lg:px-8">
        <div role="status" aria-live="polite" className="flex flex-col gap-[var(--space-3)] rounded-[var(--radius-xl)] bg-surface-secondary p-[var(--space-4)]">
          <Header decision={decision} />
          <p className="text-[length:var(--text-body)] leading-[1.375rem] text-[var(--text-primary)] [overflow-wrap:anywhere]">{decision.question}</p>
          <Body decision={decision} reply={reply} />
        </div>
      </div>
    </section>
  )
}
