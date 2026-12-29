import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NativeVoiceSession, type NativeVoiceBridge } from '@/lib/voice/native'
import { INITIAL_VOICE_STATE, type VoiceDecisionUi, type VoiceUiState } from '@/lib/voice/state'
import type { UseVoice } from '../use-voice'
import { RESOLVED_VISIBLE_MS, VoiceDecision } from '../voice-decision'

const ID = 'dec_000000000001'
const CHOICE = { option: 2, label: 'Everyone at once', text: null }

function decision(over: Partial<VoiceDecisionUi> = {}): VoiceDecisionUi {
  return { decisionId: ID, phase: 'confirm', question: 'Which tenants go first?', choice: CHOICE, by: null, ...over }
}

function voiceWith(d: VoiceDecisionUi | null, controller: Record<string, unknown> | null = { decisionReply: vi.fn() }): UseVoice {
  const state: VoiceUiState = { ...INITIAL_VOICE_STATE, status: 'on', decision: d }
  return {
    enabled: true, unavailable: null, installing: null, mode: 'hands-free', state, phase: 'listening',
    controller: controller as unknown as UseVoice['controller'], inShell: false, chip: null, note: null, showNote: vi.fn(), onTap: vi.fn(),
  }
}

beforeEach(() => vi.clearAllMocks())
afterEach(() => vi.useRealTimers())

describe('VoiceDecision', () => {
  it('renders nothing without a decision, or with voice off', () => {
    expect(render(<VoiceDecision voice={voiceWith(null)} />).container.innerHTML).toBe('')
    expect(render(<VoiceDecision voice={{ ...voiceWith(decision()), enabled: false }} />).container.innerHTML).toBe('')
  })

  it('says it is listening, in words, with no buttons yet', () => {
    render(<VoiceDecision voice={voiceWith(decision({ phase: 'listening', choice: null }))} />)
    expect(screen.getByText('Listening for your answer')).toBeTruthy()
    expect(screen.getByText('Which tenants go first?')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('names the choice and offers Yes, No and Cancel, decide later, each at least 44px high', () => {
    render(<VoiceDecision voice={voiceWith(decision())} />)
    expect(screen.getByText('Waiting for your yes')).toBeTruthy()
    expect(screen.getByText('Send: 2 · Everyone at once?')).toBeTruthy()
    for (const name of ['Yes', 'No', 'Cancel, decide later']) {
      const button = screen.getByRole('button', { name })
      expect(button.className).toContain('min-h-11')
      expect(button.className).toContain('min-w-11')
    }
  })

  it.each([
    ['Yes', 'yes'],
    ['No', 'no'],
    ['Cancel, decide later', 'cancel'],
  ])('sends %s as a decision_reply for this decision and answers nothing itself', (name, reply) => {
    const decisionReply = vi.fn()
    render(<VoiceDecision voice={voiceWith(decision(), { decisionReply })} />)
    fireEvent.click(screen.getByRole('button', { name }))
    expect(decisionReply).toHaveBeenCalledTimes(1)
    expect(decisionReply).toHaveBeenCalledWith(ID, reply)
  })

  it("quotes the operator's own words as the choice", () => {
    render(<VoiceDecision voice={voiceWith(decision({ choice: { option: null, label: null, text: 'wait a day' } }))} />)
    expect(screen.getByText('Send: “wait a day”?')).toBeTruthy()
  })

  it('shows what to say instead of buttons where the controller cannot send a reply (the mobile shell)', () => {
    render(<VoiceDecision voice={voiceWith(decision(), {})} />)
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText('Send: 2 · Everyone at once?')).toBeTruthy()
    expect(screen.getByText(/Say yes to send it/)).toBeTruthy()
  })

  it('shows who answered, then hides the result after a while', () => {
    vi.useFakeTimers()
    render(<VoiceDecision voice={voiceWith(decision({ phase: 'answered', by: 'operator' }))} />)
    expect(screen.getByText('Answered')).toBeTruthy()
    expect(screen.getByText(/Answered: 2 · Everyone at once/).textContent).toContain('Answered: 2 · Everyone at once')
    expect(document.querySelector('[data-voice-decision-result]')?.textContent).toBe('Answered: 2 · Everyone at once, by you')
    expect(screen.queryByRole('button')).toBeNull()
    act(() => { vi.advanceTimersByTime(RESOLVED_VISIBLE_MS + 1) })
    expect(document.querySelector('[data-voice-decision]')).toBeNull()
  })

  it('names a member who answered it, and a withdrawn decision as withdrawn', () => {
    const { unmount } = render(<VoiceDecision voice={voiceWith(decision({ phase: 'answered', by: 'Dana' }))} />)
    expect(document.querySelector('[data-voice-decision-result]')?.textContent).toBe('Answered: 2 · Everyone at once, by Dana')
    unmount()
    render(<VoiceDecision voice={voiceWith(decision({ phase: 'withdrawn' }))} />)
    expect(screen.getByText('Withdrawn')).toBeTruthy()
    expect(screen.getByText('Withdrawn by the agent')).toBeTruthy()
  })
})

describe('VoiceDecision on the native shell controller', () => {
  const READY = { type: 'ready', protocol: 1, sessionId: 's', input: { encoding: 'pcm16', sampleRate: 16000 }, output: { encoding: 'pcm16', sampleRate: 24000 }, stt: { provider: 'local', partials: true }, tts: { provider: 'local', voice: null }, onset: { threshold: 0.02, minSpeechMs: 250 }, backgrounding: 'native', limits: { maxUtteranceSeconds: 60 } }
  const CONFIRM = { type: 'decision', decisionId: ID, phase: 'confirm', question: 'Which tenants go first?', choice: CHOICE }

  /** A real native voice session on a stubbed shell bridge, as the page has it after the shell forwards a decision frame. */
  async function shellVoice(extra: Record<string, unknown>) {
    let forward: (frame: unknown) => void = () => {}
    const bridge = {
      runtime: 'tauri', voiceStart: vi.fn(async (_input: unknown, onFrame: (frame: unknown) => void) => { forward = onFrame; return { ok: true } }),
      voiceStop: vi.fn(async () => ({ ok: true })), voicePtt: vi.fn(async () => ({ ok: true })), ...extra,
    } as unknown as NativeVoiceBridge
    const session = new NativeVoiceSession(bridge, { sessionId: 's', mode: 'hands-free', origin: 'https://gw.example.test' })
    await session.start()
    forward(READY)
    forward(CONFIRM)
    const voice = voiceWith(null, session as unknown as Record<string, unknown>)
    return { session, voice: { ...voice, state: session.getSnapshot(), inShell: true } }
  }

  it.each([
    ['Yes', 'yes'],
    ['No', 'no'],
    ['Cancel, decide later', 'cancel'],
  ])('a tap on %s reaches the shell command with the decision id and the word', async (name, reply) => {
    const voiceDecisionReply = vi.fn(async () => ({ ok: true }))
    const { voice } = await shellVoice({ voiceDecisionReply })
    render(<VoiceDecision voice={voice} />)
    fireEvent.click(screen.getByRole('button', { name }))
    expect(voiceDecisionReply).toHaveBeenCalledTimes(1)
    expect(voiceDecisionReply).toHaveBeenCalledWith({ decisionId: ID, reply })
  })

  it('shows the words to say, and no buttons, on a shell that has no decision command', async () => {
    const { voice } = await shellVoice({})
    render(<VoiceDecision voice={voice} />)
    expect(screen.getByText('Send: 2 · Everyone at once?')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })
})
