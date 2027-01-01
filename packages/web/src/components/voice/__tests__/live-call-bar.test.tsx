import { act, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Notices } from '@/components/ui/notices'
import { endLiveCall, liveCall, showingCall } from '@/lib/voice/live-call'
import { queryKeys } from '@/lib/query-keys'
import { fakeCall } from '@/test/fake-voice-call'
import { findNotice, noticeTitles } from '@/test/notices'
import { LiveCallHost } from '../live-call-bar'

const getSession = vi.hoisted(() => vi.fn(async (id: string) => ({ id, title: 'Release plan' })))
vi.mock('@/lib/api', () => ({ api: { getSession } }))

function Where() {
  return <output data-testid="where">{useLocation().pathname}{useLocation().search}</output>
}

function renderHost() {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/todos']}>
        <LiveCallHost />
        <Where />
        <Notices />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

let client: QueryClient

const bar = () => screen.queryByRole('region', { name: 'Voice call' })

/** Marks left by a test would read to the next as a control still showing its call. */
const marks: Array<() => void> = []
const onScreen = () => { marks.push(showingCall()) }

afterEach(() => { act(() => { endLiveCall(); marks.splice(0).forEach((release) => release()) }) })

describe('the call bar', () => {
  it('is absent with no call running', () => {
    renderHost()
    expect(bar()).toBeNull()
  })

  it('shows the running call and its chat, and follows what the call is doing', async () => {
    renderHost()
    let call!: ReturnType<typeof fakeCall>
    act(() => { call = fakeCall('s1') })
    expect(bar()?.textContent).toContain('Voice call · Connecting')
    expect(await screen.findByText('Release plan')).toBeTruthy()
    act(() => call.dispatch({ type: 'suspended' }))
    expect(bar()?.textContent).toContain('Voice call · Paused')
  })

  it('stands aside while the chat shows its own control', () => {
    renderHost()
    act(() => { fakeCall('s1') })
    let release!: () => void
    act(() => { release = showingCall() })
    expect(bar()).toBeNull()
    act(() => release())
    expect(bar()).not.toBeNull()
  })

  it('takes a new name for the chat when the chat is renamed', async () => {
    renderHost()
    act(() => { fakeCall('s1') })
    expect(await screen.findByText('Release plan')).toBeTruthy()
    getSession.mockResolvedValueOnce({ id: 's1', title: 'Launch notes' })
    await act(() => client.invalidateQueries({ queryKey: queryKeys.sessions.all }))
    expect(await screen.findByText('Launch notes')).toBeTruthy()
  })

  it('leads back to the chat without touching the call', () => {
    renderHost()
    let call!: ReturnType<typeof fakeCall>
    act(() => { call = fakeCall('s1') })
    fireEvent.click(bar()!.querySelector('[data-live-call-open]')!)
    expect(screen.getByTestId('where').textContent).toContain('?session=s1')
    expect(call.stopped).toBe(0)
  })

  it('ends the call', () => {
    renderHost()
    let call!: ReturnType<typeof fakeCall>
    act(() => { call = fakeCall('s1') })
    fireEvent.click(screen.getByRole('button', { name: 'End voice mode' }))
    expect(call.stopped).toBe(1)
    expect(bar()).toBeNull()
    expect(liveCall()).toBeNull()
  })

  it('offers hold to talk in push-to-talk, with one end button', () => {
    renderHost()
    let call!: ReturnType<typeof fakeCall>
    act(() => { call = fakeCall('s1', 'push-to-talk') })
    act(() => call.dispatch({ type: 'resumed' }))
    const talk = bar()!.querySelector('[data-voice-control]')!
    fireEvent.pointerDown(talk)
    fireEvent.pointerUp(talk)
    expect(call.presses).toEqual(['down', 'up'])
    expect(screen.getAllByRole('button', { name: 'End voice mode' })).toHaveLength(1)
  })

  it('ends a held talk when the bar goes while the button is down', () => {
    renderHost()
    let call!: ReturnType<typeof fakeCall>
    act(() => { call = fakeCall('s1', 'push-to-talk') })
    act(() => call.dispatch({ type: 'resumed' }))
    fireEvent.pointerDown(bar()!.querySelector('[data-voice-control]')!)
    act(onScreen)
    expect(bar()).toBeNull()
    // Releasing twice is harmless: the controller ignores a release with nothing held.
    expect(call.presses.slice(0, 2)).toEqual(['down', 'up'])
  })

  it('ends the call when the signed-in app goes away', () => {
    const view = renderHost()
    let call!: ReturnType<typeof fakeCall>
    act(() => { call = fakeCall('s1') })
    view.unmount()
    expect(call.stopped).toBe(1)
  })

  it('says why a call failed while its chat was out of sight', async () => {
    renderHost()
    let call!: ReturnType<typeof fakeCall>
    act(() => { call = fakeCall('s1') })
    act(() => call.dispatch({ type: 'failed', message: 'The connection could not be restored.' }))
    expect(await findNotice()).toBe('Voice mode ended')
  })

  it('says nothing when the chat was there to show the failure', () => {
    renderHost()
    let call!: ReturnType<typeof fakeCall>
    act(() => { call = fakeCall('s1') })
    act(onScreen)
    act(() => call.dispatch({ type: 'failed', message: 'The connection could not be restored.' }))
    expect(noticeTitles()).not.toContain('Voice mode ended')
  })
})
