import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useEffect, useState } from 'react'
import { createBrowserRouter, Link, Route, RouterProvider, Routes, useBlocker, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { phoneBackDriver, phoneStage } from '../back-driver'
import * as motion from '../motion'
import { PhoneStack } from '../phone-stack'
import { usePhoneScreen } from '../screen-router'

const mounts = new Map<string, number>()
let blocking = false

/** One page for every address: it says where it is and moves the ways a page moves. */
function Probe() {
  const location = useLocation()
  const navigate = useNavigate()
  const { id = '' } = useParams()
  const [params] = useSearchParams()
  const place = usePhoneScreen()!
  const chat = params.get('session')
  const name = chat ? `chat ${chat}` : location.pathname === '/' ? 'chats' : location.pathname.slice(1)
  const [born] = useState(name)
  useEffect(() => { mounts.set(born, (mounts.get(born) ?? 0) + 1) }, [born])
  return (
    <section aria-label={name}>
      <h1>{name}</h1>
      <span>{`${name} depth ${place.depth}${place.top ? ' top' : ''}${place.backLabel ? ` back to ${place.backLabel}` : ''}`}</span>
      <div data-testid={`${name} scroller`}>{id}</div>
      <input aria-label={`${name} field`} />
      <Link to="/cron/job">{`${name} open job`}</Link>
      <button onClick={() => navigate('/?session=a')}>{`${name} open a`}</button>
      <button onClick={() => navigate('/')}>{`${name} go to chats`}</button>
      <button onClick={() => navigate('/cron')}>{`${name} go to cron`}</button>
      <button onClick={() => navigate('/?session=b')}>{`${name} open b`}</button>
      <button onClick={() => navigate(`${location.pathname}?filter=x`)}>{`${name} filter`}</button>
      <button onClick={() => navigate('/?session=settled', { replace: true })}>{`${name} settle`}</button>
      <button onClick={() => navigate(`${location.pathname}${location.search || '?'}&own=1`, { replace: true })}>{`${name} settle own`}</button>
      <button onClick={() => navigate('/?session=a', { replace: true, state: { adopt: true } })}>{`${name} adopt a`}</button>
      <button onClick={() => navigate(-1)}>{`${name} minus one`}</button>
      <button onClick={() => navigate('/', { replace: true })}>{`${name} return to chats`}</button>
      <button onClick={() => navigate('/cron', { replace: true })}>{`${name} return to cron`}</button>
      <button onClick={() => navigate('/?session=a&message=m9')}>{`${name} open a message`}</button>
      <button onClick={() => navigate('/?session=a&message=m9', { replace: true })}>{`${name} return to a message`}</button>
      <button onClick={place.back}>{`${name} back`}</button>
      <button onClick={place.gone}>{`${name} gone`}</button>
    </section>
  )
}

function Guard() {
  const place = usePhoneScreen()!
  return place.top ? <Blocker /> : null
}

function Blocker() {
  const blocker = useBlocker(({ historyAction }) => blocking && historyAction === 'POP')
  return blocker.state === 'blocked' ? <p>leave?</p> : null
}

const routes = (
  <>
    <Guard />
    <Routes>
      <Route path="/" element={<Probe />} />
      <Route path="/cron" element={<Probe />} />
      <Route path="/cron/:id" element={<Probe />} />
      <Route path="*" element={<Probe />} />
    </Routes>
  </>
)

let router: ReturnType<typeof createBrowserRouter>

function mount(path = '/') {
  window.history.pushState(null, '', path)
  router = createBrowserRouter([{ path: '*', element: <PhoneStack barItems={['/']}>{routes}</PhoneStack> }])
  return render(<RouterProvider router={router} />)
}

const idx = () => (window.history.state as { idx: number }).idx
const layer = (name: string) => screen.getByText(new RegExp(`^${name} depth`), { ignore: 'script' }).closest<HTMLElement>('[data-screen]')!
const layers = () => [...document.querySelectorAll<HTMLElement>('[data-screen]')]
const press = async (name: string) => {
  const control = [...document.querySelectorAll<HTMLElement>('button, a')].find((element) => element.textContent === name)!
  await act(async () => { fireEvent.click(control) })
}
// The attribute: jsdom has no `inert` property.
const onTop = (name: string) => waitFor(() => expect(layer(name).hasAttribute('inert')).toBe(false))
const settled = () => waitFor(() => expect(layers().every((element) => !element.style.transform)).toBe(true))

/** Opens chat a, then the job over it, from the chat list. */
async function twoDeep() {
  mount('/')
  await screen.findByRole('heading', { name: 'chats' })
  await press('chats open a')
  await onTop('chat a')
  await press('chat a open job')
  await onTop('cron/job')
  await settled()
}

beforeEach(() => {
  mounts.clear()
  blocking = false
  window.sessionStorage.clear()
})

afterEach(() => {
  router.dispose()
})

describe('PhoneStack', () => {
  it('keeps the covered screens mounted, hidden and inert, in the same nodes with their scroll', async () => {
    mount('/')
    await screen.findByRole('heading', { name: 'chats' })
    const list = layer('chats')
    const scroller = screen.getByTestId('chats scroller')
    scroller.scrollTop = 120

    await press('chats open a')
    await onTop('chat a')
    await settled()
    expect(layer('chats')).toBe(list)
    expect(list.hasAttribute('inert')).toBe(true)
    expect(list.style.visibility).toBe('hidden')
    expect(list.style.display).toBe('')
    expect(screen.getByTestId('chats scroller')).toBe(scroller)
    expect(scroller.scrollTop).toBe(120)

    await press('chat a back')
    await onTop('chats')
    expect(layer('chats')).toBe(list)
    expect(scroller.scrollTop).toBe(120)
    expect(mounts.get('chats')).toBe(1)
  })

  it('tells each screen its place', async () => {
    await twoDeep()
    expect(screen.getByText('cron/job depth 2 top back to Chat')).toBeTruthy()
    expect(screen.getByText('chat a depth 1 back to Chats')).toBeTruthy()
    expect(screen.getByText('chats depth 0')).toBeTruthy()
  })

  it('turns a push to the screen beneath into a back, so the history does not grow', async () => {
    await twoDeep()
    const length = window.history.length
    await press('cron/job open a')
    await onTop('chat a')
    await settled()
    expect(idx()).toBe(1)
    expect(window.history.length).toBe(length)
    expect(layers()).toHaveLength(2)
  })

  it('goes straight back past several screens', async () => {
    await twoDeep()
    await act(async () => { await router.navigate(-2) })
    await onTop('chats')
    await settled()
    expect(layers()).toHaveLength(1)
    expect(idx()).toBe(0)
  })

  it('turns a push of the view on top into a replace', async () => {
    await twoDeep()
    await press('cron/job filter')
    await waitFor(() => expect(router.state.location.search).toBe('?filter=x'))
    expect(idx()).toBe(2)
    expect(mounts.get('cron/job')).toBe(1)
  })

  it('changes a covered screen\'s own entry on its replace, and tells the window once it is back on top', async () => {
    await twoDeep()
    await press('chat a settle own')
    expect(router.state.location.pathname).toBe('/cron/job')

    await press('cron/job back')
    await onTop('chat a')
    await waitFor(() => expect(router.state.location.search).toBe('?session=a&own=1'))
    await settled()
    expect(idx()).toBe(1)
    expect(layers()).toHaveLength(2)
    expect(mounts.get('chat a')).toBe(1)
  })

  it('drops a covered screen\'s replace to another view, so that it never changes what it shows', async () => {
    await twoDeep()
    await press('chat a settle')
    await press('chat a return to cron')
    expect(screen.getByText('chat a depth 1 back to Chats')).toBeTruthy()
    expect(layers().map((element) => element.dataset.screen)).toEqual(['chats', 'a', expect.stringContaining('/cron')])

    await press('cron/job back')
    await onTop('chat a')
    await settled()
    expect(router.state.location.search).toBe('?session=a')
    expect(mounts.get('chat a')).toBe(1)
  })

  it('lets no covered screen move the history', async () => {
    await twoDeep()
    await press('chat a minus one')
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(idx()).toBe(2)
  })

  it('brings the screen back when the navigation is held', async () => {
    await twoDeep()
    blocking = true
    await press('cron/job back')
    expect(await screen.findByText('leave?')).toBeTruthy()
    // Past the time a landing has, and the slide back after it.
    await new Promise((resolve) => setTimeout(resolve, 700))
    expect(idx()).toBe(2)
    expect(layers()).toHaveLength(3)
    expect(layer('cron/job').hasAttribute('inert')).toBe(false)
    expect(layer('cron/job').style.transform).toBe('')
  })

  it('keeps the stack when a link moves within the page', async () => {
    await twoDeep()
    await act(async () => { window.location.hash = 'part'; await new Promise((resolve) => setTimeout(resolve, 20)) })
    expect(layers()).toHaveLength(3)
    expect(idx()).toBe(3)
    await press('cron/job back')
    await onTop('chat a')
    expect(idx()).toBe(1)
  })

  it('closes what was open when a screen is pushed over it, once', async () => {
    mount('/')
    await screen.findByRole('heading', { name: 'chats' })
    const menu = document.createElement('div')
    menu.setAttribute('role', 'menu')
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    dialog.append(menu)
    const escaped = vi.fn()
    dialog.addEventListener('keydown', escaped)
    document.body.append(dialog)
    await press('chats open a')
    await onTop('chat a')
    expect(escaped).toHaveBeenCalledTimes(1)
    dialog.remove()
  })

  it('goes back by itself from a screen whose subject is gone, and skips one further down', async () => {
    await twoDeep()
    await press('chat a gone')
    await press('cron/job back')
    await onTop('chats')
    expect(idx()).toBe(0)

    await press('chats open b')
    await onTop('chat b')
    await press('chat b gone')
    await onTop('chats')
    expect(idx()).toBe(0)
  })

  it('finds its stack again after a reload', async () => {
    await twoDeep()
    const views = layers().map((element) => element.dataset.screen)
    router.dispose()
    document.body.innerHTML = ''
    router = createBrowserRouter([{ path: '*', element: <PhoneStack barItems={['/']}>{routes}</PhoneStack> }])
    render(<RouterProvider router={router} />)
    await onTop('cron/job')
    expect(layers().map((element) => element.dataset.screen)).toEqual(views)
  })

  it('seeds the screens under the address it opens on', async () => {
    mount('/cron/job')
    await onTop('cron/job')
    expect(layers().map((element) => element.dataset.screen)).toEqual(['chats', 'app:cron:/cron', 'app:cron:/cron/job'])
    await press('cron/job back')
    await onTop('cron')
    await settled()
    await press('cron back')
    await onTop('chats')
  })

  it('takes the focus off a field on a push and gives it back to what was pressed', async () => {
    mount('/')
    await screen.findByRole('heading', { name: 'chats' })
    const opener = screen.getByRole('button', { name: 'chats open a' })
    screen.getByLabelText('chats field').focus()
    await press('chats open a')
    await onTop('chat a')
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'chat a' }))
    await press('chat a back')
    await onTop('chats')
    await waitFor(() => expect(document.activeElement).toBe(opener))
  })

  it('keeps nothing of a popped screen, which Forward builds again with the same id', async () => {
    mount('/')
    await screen.findByRole('heading', { name: 'chats' })
    await press('chats open a')
    await onTop('chat a')
    await press('chat a back')
    await onTop('chats')
    await settled()
    await act(async () => { await router.navigate(1) })
    await onTop('chat a')
    // Focused with no press: what was pressed in the screen that is gone must not stand in for it.
    const link = screen.getByRole('link', { name: 'chat a open job' })
    link.focus()
    await act(async () => { await router.navigate('/cron/job') })
    await onTop('cron/job')
    await press('cron/job back')
    await onTop('chat a')
    await waitFor(() => expect(document.activeElement).toBe(link))
  })
})

describe('the drive from outside', () => {
  const driver = () => phoneBackDriver()!

  it('follows the progress it is told, and returns on cancel', async () => {
    await twoDeep()
    await act(async () => { expect(driver().start('left')).toBe(true) })
    await act(async () => { driver().progress(0.1, window.innerWidth * 0.4) })
    expect(layer('cron/job').style.transform).toBe('translate3d(40%, 0, 0)')
    expect(layer('chat a').style.visibility).toBe('')
    expect(layer('chats').style.visibility).toBe('hidden')
    await act(async () => { driver().cancel() })
    await settled()
    expect(layer('chat a').style.visibility).toBe('hidden')
    expect(idx()).toBe(2)
  })

  it('follows the fraction from the right, and with no finger', async () => {
    await twoDeep()
    await act(async () => { driver().start('right') })
    await act(async () => { driver().progress(0.25, 5) })
    expect(layer('cron/job').style.transform).toBe('translate3d(25%, 0, 0)')
    await act(async () => { driver().progress(0.5, Number.NaN) })
    expect(layer('cron/job').style.transform).toBe('translate3d(50%, 0, 0)')
  })

  it('goes back on commit, once however often it is asked before it lands', async () => {
    await twoDeep()
    await act(async () => { driver().start('left') })
    await act(async () => { driver().progress(0.5, window.innerWidth / 2) })
    await act(async () => {
      expect(driver().commit()).toBe(true)
      expect(driver().commit()).toBe(true)
    })
    await onTop('chat a')
    await settled()
    expect(idx()).toBe(1)
  })

  it('has nothing to slide or take at the bottom', async () => {
    mount('/')
    await screen.findByRole('heading', { name: 'chats' })
    expect(driver().start('left')).toBe(false)
    expect(driver().commit()).toBe(false)
  })

  it('closes an open overlay first', async () => {
    await twoDeep()
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    const closed = vi.fn(() => dialog.remove())
    dialog.addEventListener('keydown', (event) => { if (event.key === 'Escape') closed() })
    document.body.append(dialog)
    expect(driver().start('left')).toBe(false)
    await act(async () => { expect(driver().commit()).toBe(true) })
    expect(closed).toHaveBeenCalledTimes(1)
    expect(idx()).toBe(2)
  })

  it('is gone with the stage', async () => {
    const { unmount } = mount('/')
    await screen.findByRole('heading', { name: 'chats' })
    unmount()
    expect(phoneBackDriver()).toBeNull()
  })
})

describe('the swipe from the edge', () => {
  const pointer = (type: string, x: number) =>
    window.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: 300, cancelable: true }))

  async function swipe(end: 'pointerup' | 'pointercancel', share: number) {
    await act(async () => {
      pointer('pointerdown', 5)
      pointer('pointermove', 5 + window.innerWidth * share)
    })
    await act(async () => { pointer(end, 5 + window.innerWidth * share) })
  }

  it('follows the finger and goes back past the threshold', async () => {
    await twoDeep()
    await act(async () => {
      pointer('pointerdown', 5)
      pointer('pointermove', 5 + window.innerWidth * 0.5)
    })
    expect(layer('cron/job').style.transform).toBe('translate3d(50%, 0, 0)')
    expect(layer('chat a').style.transform).toBe('translate3d(-12.5%, 0, 0)')
    await act(async () => { pointer('pointerup', 5 + window.innerWidth * 0.5) })
    await onTop('chat a')
    await settled()
    expect(idx()).toBe(1)
  })

  it('never goes back on a cancelled pointer', async () => {
    await twoDeep()
    const go = vi.spyOn(window.history, 'go')
    await swipe('pointercancel', 0.9)
    await settled()
    expect(go).not.toHaveBeenCalled()
    expect(idx()).toBe(2)
    go.mockRestore()
  })

  it('hands the gesture to the system, whose cancelled touch does not end it', async () => {
    await twoDeep()
    await act(async () => {
      pointer('pointerdown', 5)
      pointer('pointermove', 60)
    })
    await act(async () => { phoneBackDriver()!.start('left') })
    await act(async () => { pointer('pointercancel', 60) })
    await act(async () => { phoneBackDriver()!.progress(0.6, Number.NaN) })
    expect(layer('cron/job').style.transform).toBe('translate3d(60%, 0, 0)')
    await act(async () => { phoneBackDriver()!.commit() })
    await onTop('chat a')
    expect(idx()).toBe(1)
  })
})

describe('who slides, and who owns the edge', () => {
  const transforms = () => layers().map((element) => element.style.transform).filter(Boolean)
  const back = async () => {
    const landed = new Promise<void>((resolve) => window.addEventListener('popstate', () => resolve(), { once: true }))
    await act(async () => { void router.navigate(-1); await landed })
    await onTop('chat a')
  }
  afterEach(() => { vi.unstubAllGlobals() })

  it('slides a Back it did not ask for, with the popped screen on its way out', async () => {
    await twoDeep()
    await back()
    expect(transforms()).toContain('translate3d(100%, 0, 0)')
    await settled()
    expect(layers()).toHaveLength(2)
  })

  it('mounts a view once while its upper copy slides out', async () => {
    await twoDeep()
    await press('cron/job open a message')
    await waitFor(() => expect(idx()).toBe(3))
    await settled()
    const born = mounts.get('chat a')!
    await press('chat a back')
    await onTop('cron/job')
    const views = () => layers().map((element) => element.dataset.screen)
    expect(transforms()).toContain('translate3d(100%, 0, 0)')
    expect(views()).toEqual(['chats', 'app:cron:/cron/job', 'a'])
    expect(mounts.get('chat a')).toBe(born)
    await settled()
    expect(views()).toEqual(['chats', 'a', 'app:cron:/cron/job'])
    expect(mounts.get('chat a')).toBe(born + 1)
  })

  it('puts a screen in the place of a popped one with the same view, with no slide and never both', async () => {
    await twoDeep()
    await press('cron/job open a message')
    await waitFor(() => expect(idx()).toBe(3))
    await settled()
    await press('cron/job gone')
    const copies: number[] = []
    const count = () => copies.push(layers().filter((element) => element.dataset.screen === 'a').length)
    const watch = new MutationObserver(count)
    watch.observe(document.body, { childList: true, subtree: true })
    await act(async () => {
      window.dispatchEvent(new PointerEvent('pointerdown', { clientX: 5, clientY: 300 }))
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: 5 + window.innerWidth / 2, clientY: 300 }))
    })
    // There is nothing to uncover, so the screen stays where it is; the swipe still decides.
    expect(transforms()).toEqual([])
    await act(async () => { window.dispatchEvent(new PointerEvent('pointerup', { clientX: 5 + window.innerWidth / 2, clientY: 300 })) })
    await waitFor(() => expect(idx()).toBe(1))
    await onTop('chat a')
    expect(transforms()).toEqual([])
    watch.disconnect()
    expect(new Set(copies)).toEqual(new Set([1]))
    expect(layers().map((element) => element.dataset.screen)).toEqual(['chats', 'a'])
  })

  it('keeps a composer that adopts its chat while that chat is still sliding out over it', async () => {
    mount('/')
    await screen.findByRole('heading', { name: 'chats' })
    const go = (to: string | number, options?: object) => act(async () => { await router.navigate(to as string, options) })
    const views = () => layers().map((element) => element.dataset.screen)
    await go('/', { state: { screen: 'new:1' } })
    await settled()
    const composer = layers().at(-1)!
    await go('/?session=x')
    await settled()
    await go(-1)
    await waitFor(() => expect(idx()).toBe(1))
    expect(views()).toEqual(['chats', 'new:1', 'x'])

    await go('/?session=x', { replace: true, state: { adopt: true } })
    expect(views()).toEqual(['chats', 'x'])
    expect(layers().at(-1)).toBe(composer)
    expect(composer.hasAttribute('inert')).toBe(false)
  })

  it('keeps one that settles on that chat with the More sheet open', async () => {
    mount('/')
    await screen.findByRole('heading', { name: 'chats' })
    const go = (to: string | number, options?: object) => act(async () => { await router.navigate(to as string, options) })
    const views = () => layers().map((element) => element.dataset.screen)
    await go('/', { state: { screen: 'new:1' } })
    await settled()
    const composer = layers().at(-1)!
    await go('/?session=a')
    await settled()
    await go(-1)
    await waitFor(() => expect(idx()).toBe(1))
    await go('/more')
    expect(views()).toEqual(['chats', 'new:1', 'a'])

    const control = [...composer.querySelectorAll('button')].find((element) => element.textContent?.endsWith('adopt a'))!
    await act(async () => { fireEvent.click(control) })
    expect(views()).toEqual(['chats', 'a'])
    expect(layers().at(-1)).toBe(composer)
  })

  it('arms no gesture and slides no Back of the browser\'s own on an iPhone', async () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)', maxTouchPoints: 5 })
    await twoDeep()
    expect(screen.queryByTestId('edge-back-gutter')).toBeNull()
    await back()
    expect(transforms()).toEqual([])
    expect(layers()).toHaveLength(2)
  })

  it('still slides a back that was pressed there', async () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPad; CPU OS 19_0 like Mac OS X)', maxTouchPoints: 5 })
    await twoDeep()
    await press('cron/job back')
    await onTop('chat a')
    expect(transforms()).toContain('translate3d(100%, 0, 0)')
  })

  it('slides a replace that takes the top screen off there, which no browser animates', async () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)', maxTouchPoints: 5 })
    await twoDeep()
    await press('cron/job return to a message')
    await onTop('chat a')
    expect(transforms()).toContain('translate3d(100%, 0, 0)')
    await settled()
    expect(layers()).toHaveLength(2)
  })

  it('goes back with no slide where motion is reduced', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduced-motion'), addEventListener: () => {}, removeEventListener: () => {} }))
    await twoDeep()
    await act(async () => {
      window.dispatchEvent(new PointerEvent('pointerdown', { clientX: 5, clientY: 300 }))
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: 5 + window.innerWidth / 2, clientY: 300 }))
    })
    expect(transforms()).toEqual([])
    await act(async () => { window.dispatchEvent(new PointerEvent('pointerup', { clientX: 5 + window.innerWidth / 2, clientY: 300 })) })
    await onTop('chat a')
    expect(transforms()).toEqual([])
    expect(idx()).toBe(1)
  })
})

// What Android 14 was measured to deliver (specs/025-phone-screens/design.md, "Android").
describe('what the system\'s Back delivers', () => {
  const driver = () => phoneBackDriver()!
  /** Where each paint put the top screen, and over how long. */
  const painting = () => {
    const spy = vi.spyOn(motion, 'paint')
    return () => spy.mock.calls.map(([, progress, ms]) => [progress, ms])
  }
  afterEach(() => { vi.restoreAllMocks() })

  it('takes a button press, a start and a commit with no progress, as a plain back with the full slide', async () => {
    await twoDeep()
    const painted = painting()
    await act(async () => {
      expect(driver().start('left')).toBe(true)
      expect(driver().commit()).toBe(true)
    })
    await onTop('chat a')
    await waitFor(() => expect(painted()).toContainEqual([1, 350]))
    expect(painted()).toContainEqual([0, 0])
    expect(idx()).toBe(1)
  })

  it('finishes from wherever a lagging fraction left the screen, however little that is', async () => {
    await twoDeep()
    const painted = painting()
    await act(async () => { driver().start('right') })
    await act(async () => { driver().progress(0.1, 5) })
    await act(async () => { driver().commit() })
    await onTop('chat a')
    await waitFor(() => expect(painted().some(([progress, ms]) => progress === 1 && ms! > 0)).toBe(true))
    const slide = painted().findIndex(([progress, ms]) => progress === 1 && ms! > 0)
    expect(painted()[slide - 1]).toEqual([0.1, 0])
    expect(idx()).toBe(1)
  })

  it('plays a POP that lands in the slide back from where the screen is, and goes back once', async () => {
    await twoDeep()
    const top = layer('cron/job')
    await act(async () => { driver().start('left') })
    await act(async () => { driver().progress(0.6, Number.NaN) })
    // The activity gave up on its commit: it cancels with no finger lifted, then steps the history itself.
    await act(async () => { driver().cancel() })
    // Part way through the slide, as a browser would report it.
    Object.defineProperty(top, 'offsetWidth', { value: 400 })
    const computed = window.getComputedStyle.bind(window)
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) =>
      element === top ? ({ transform: 'matrix(1, 0, 0, 1, 120, 0)' } as CSSStyleDeclaration) : computed(element, pseudo))
    const painted = painting()
    const landed = new Promise<void>((resolve) => window.addEventListener('popstate', () => resolve(), { once: true }))
    await act(async () => { window.history.back(); await landed })
    await onTop('chat a')
    await waitFor(() => expect(painted()).toContainEqual([1, 350]))
    expect(painted()[painted().findIndex(([progress]) => progress === 1) - 1]).toEqual([0.3, 0])
    await settled()
    expect(idx()).toBe(1)
    expect(layers()).toHaveLength(2)
  })

  it('takes a commit that no start came before', async () => {
    await twoDeep()
    await act(async () => { expect(driver().commit()).toBe(true) })
    await onTop('chat a')
    expect(idx()).toBe(1)
  })
})

describe('an address that names what is beneath', () => {
  const views = () => layers().map((element) => element.dataset.screen)

  it('goes back for a replace to the screen beneath, which comes back as it was left', async () => {
    mount('/')
    await screen.findByRole('heading', { name: 'chats' })
    const list = layer('chats')
    await press('chats open a')
    await onTop('chat a')
    await press('chat a return to chats')
    await onTop('chats')
    await settled()
    expect(views()).toEqual(['chats'])
    expect(layer('chats')).toBe(list)
    expect(idx()).toBe(0)
    expect(screen.queryByTestId('edge-back-gutter')).toBeNull()
  })

  it('does the same for a list that is not the bottom screen', async () => {
    mount('/')
    await screen.findByRole('heading', { name: 'chats' })
    await press('chats go to cron')
    await onTop('cron')
    const list = layer('cron')
    await press('cron open job')
    await onTop('cron/job')
    await press('cron/job return to cron')
    await onTop('cron')
    await settled()
    expect(views()).toEqual(['chats', 'app:cron:/cron'])
    expect(layer('cron')).toBe(list)
    expect(idx()).toBe(1)
  })

  it('takes the top screen off for a replace from outside the screens', async () => {
    mount('/')
    await screen.findByRole('heading', { name: 'chats' })
    const list = layer('chats')
    await press('chats open a')
    await onTop('chat a')
    await act(async () => { await router.navigate('/', { replace: true }) })
    await onTop('chats')
    await settled()
    expect(views()).toEqual(['chats'])
    expect(layer('chats')).toBe(list)
    expect(screen.queryByTestId('edge-back-gutter')).toBeNull()
  })

  it('keeps a filter the screen beneath has and the link does not name', async () => {
    mount('/')
    await screen.findByRole('heading', { name: 'chats' })
    await press('chats go to cron')
    await onTop('cron')
    await press('cron filter')
    await waitFor(() => expect(router.state.location.search).toBe('?filter=x'))
    await press('cron open job')
    await onTop('cron/job')
    await press('cron/job go to cron')
    await onTop('cron')
    expect(router.state.location.search).toBe('?filter=x')
    expect(idx()).toBe(1)
  })

  it('ends on the address a push asks for when the screen beneath does not have it', async () => {
    await twoDeep()
    await press('cron/job open a message')
    await waitFor(() => expect(router.state.location.search).toBe('?session=a&message=m9'))
    await onTop('chat a')
    expect(idx()).toBe(3)
  })

  it('ends on the address a replace asks for, in the screen that was beneath', async () => {
    mount('/')
    await screen.findByRole('heading', { name: 'chats' })
    await press('chats open a')
    await onTop('chat a')
    await press('chat a open job')
    await onTop('cron/job')
    await press('cron/job return to a message')
    await onTop('chat a')
    await settled()
    expect(router.state.location.search).toBe('?session=a&message=m9')
    expect(views()).toEqual(['chats', 'a'])
  })
})

describe('a deleted screen between the top one and the one a replace joins', () => {
  it('leaves the browser\'s Back inside the stack', async () => {
    mount('/')
    await screen.findByRole('heading', { name: 'chats' })
    await press('chats go to cron')
    await onTop('cron')
    const list = layer('cron')
    await press('cron open a')
    await onTop('chat a')
    await press('chat a open b')
    await onTop('chat b')
    await press('chat a gone')
    await act(async () => { await router.navigate('/cron?filter=z', { replace: true }) })
    await onTop('cron')
    await settled()

    await act(async () => { await router.navigate(-1) })
    await waitFor(() => expect(router.state.location.pathname).toBe('/cron'))
    expect(idx()).toBe(2)
    expect(layers().map((element) => element.dataset.screen)).toEqual(['chats', 'app:cron:/cron'])
    expect(layer('cron')).toBe(list)
    await press('cron back')
    await onTop('chats')
    expect(idx()).toBe(0)
  })
})

describe('what a new load in the same tab finds', () => {
  const views = () => layers().map((element) => element.dataset.screen)
  const again = async (path: string) => {
    mount('/')
    await screen.findByRole('heading', { name: 'chats' })
    await press('chats open a')
    await onTop('chat a')
    router.dispose()
    document.body.innerHTML = ''
    mount(path)
  }

  it('shows the address it loaded, over the screens it would have been reached through', async () => {
    await again('/cron/job')
    await onTop('cron/job')
    expect(views()).toEqual(['chats', 'app:cron:/cron', 'app:cron:/cron/job'])
  })

  it('still has its back where storage refuses the write', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full') })
    mount('/cron/job')
    await onTop('cron/job')
    expect(views()).toEqual(['chats', 'app:cron:/cron', 'app:cron:/cron/job'])
    await press('cron/job back')
    await onTop('cron')
    vi.restoreAllMocks()
  })
})

describe('back inside a custom app', () => {
  const backs = async (back: () => Promise<void>) => {
    mount('/')
    await screen.findByRole('heading', { name: 'chats' })
    // An app's own links go through the window, each adding an entry to the one screen.
    for (const path of ['/apps/demo', '/apps/demo/one', '/apps/demo/one/two']) await act(async () => { await router.navigate(path) })
    await settled()
    const app = layers().at(-1)!
    expect(layers()).toHaveLength(2)

    for (const path of ['/apps/demo/one', '/apps/demo']) {
      await back()
      await waitFor(() => expect(router.state.location.pathname).toBe(path))
      await settled()
      expect(layers().at(-1)).toBe(app)
    }
    await back()
    await onTop('chats')
    await settled()
    expect(layers()).toHaveLength(1)
    // The app's frame was built once.
    expect([...mounts].filter(([name]) => name.startsWith('apps/'))).toEqual([['apps/demo', 1]])
  }

  it('steps back one page at a time by the back control', async () => {
    await backs(() => press(`${router.state.location.pathname.slice(1)} back`))
  })

  it('steps back one page at a time by the swipe, which slides nothing inside the app', async () => {
    const moved: string[] = []
    await backs(async () => {
      const inside = router.state.location.pathname !== '/apps/demo'
      const pointer = (type: string, x: number) => window.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: 300 }))
      await act(async () => {
        pointer('pointerdown', 5)
        pointer('pointermove', 5 + window.innerWidth * 0.9)
      })
      if (inside) moved.push(...layers().map((element) => element.style.transform).filter(Boolean))
      await act(async () => { pointer('pointerup', 5 + window.innerWidth * 0.9) })
    })
    expect(moved).toEqual([])
  })
})

describe('what is asked of the stage from outside its screens', () => {
  it('pushes a link\'s screen, and moves nothing when it is already on top', async () => {
    mount('/')
    await screen.findByRole('heading', { name: 'chats' })
    await act(async () => { phoneStage()!.openOutside('/?session=a') })
    await onTop('chat a')
    await settled()
    const length = window.history.length

    await act(async () => { phoneStage()!.openOutside('/?session=a&message=m9') })
    await waitFor(() => expect(router.state.location.search).toBe('?session=a&message=m9'))
    expect(window.history.length).toBe(length)
    expect(idx()).toBe(1)
    expect(mounts.get('chat a')).toBe(1)
  })

  it('names the screen itself for a link that asks the chat page for a tab', async () => {
    mount('/')
    await screen.findByRole('heading', { name: 'chats' })
    await act(async () => { phoneStage()!.openOutside('/?open=todos') })
    await waitFor(() => expect(router.state.location.pathname).toBe('/todos'))
  })

  it('skips every screen of a deleted view', async () => {
    await twoDeep()
    await act(async () => { phoneStage()!.goneView('a') })
    await press('cron/job back')
    await onTop('chats')
    await settled()
    expect(idx()).toBe(0)
  })
})

