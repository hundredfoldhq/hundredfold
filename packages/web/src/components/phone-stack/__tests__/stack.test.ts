import { describe, expect, it } from 'vitest'
import {
  holds,
  live,
  locationOf,
  markGone,
  parentsOf,
  reduce,
  screenLocation,
  settle,
  stepsBack,
  viewOf,
  type Stack,
  type StackEvent,
} from '../stack'

type Step = [type: StackEvent['type'], path: string, index: number, extra?: { key?: string; state?: unknown; adopt?: boolean }]

/** The key defaults to one the index and path give, so a POP names the entry that was pushed there. */
function run(steps: Step[], from: Stack = []) {
  let stack = from
  const transitions: string[] = []
  for (const [type, path, index, extra] of steps) {
    const location = locationOf(path, extra?.state ?? null, extra?.key ?? `${index}:${path}`)
    const reduced = reduce(stack, { type, location, index, adopt: extra?.adopt })
    stack = reduced.stack
    transitions.push(reduced.transition)
  }
  return { stack, transitions, views: stack.map((screen) => screen.view), last: transitions.at(-1) }
}

const OPEN: Step[] = [['POP', '/', 0], ['PUSH', '/?session=a', 1], ['PUSH', '/todos/ABC-1', 2]]

describe('viewOf', () => {
  const view = (path: string, state?: unknown) => viewOf(locationOf(path, state ?? null))

  it('tells the screens apart as the design lists them', () => {
    expect(view('/')).toBe('chats')
    expect(view('/', { section: 'consoles' })).toBe('consoles')
    expect(view('/?session=abc')).toBe('abc')
    expect(view('/?employee=ada')).toBe('new:employee=ada')
    expect(view('/todos')).toBe('todos:')
    expect(view('/todos/b/attention')).toBe('todos:')
    expect(view('/todos/ABC-1')).toBe('todo:ABC-1')
    expect(view('/todos/ABC-1?view=board')).toBe('todo-board:ABC-1')
    expect(view('/settings')).not.toBe(view('/settings/appearance'))
    expect(view('/cron')).not.toBe(view('/cron/job-1'))
    expect(view('/notes')).not.toBe(view('/notes/n/today'))
    expect(view('/calendar')).toBe('calendar:')
  })

  it('counts a pushed view of a page, and no other query', () => {
    expect(view('/memory?add=1')).not.toBe(view('/memory'))
    expect(view('/memory?entry=one')).not.toBe(view('/memory?entry=two'))
    expect(view('/settings/apps?webhooks=x')).not.toBe(view('/settings/apps'))
    expect(view('/memory?q=words')).toBe(view('/memory'))
    expect(view('/cron?filter=enabled')).toBe(view('/cron'))
    expect(view('/todos?project=p')).toBe(view('/todos'))
  })

  it('reads what has no address from the state, and keeps an app one screen', () => {
    expect(view('/?session=abc', { screen: 'file:notes.md' })).toBe('file:notes.md')
    expect(view('/apps/meals/today')).toBe(view('/apps/meals'))
    expect(view('/apps/meals')).toBe('apps:meals')
  })
})

describe('reduce', () => {
  it('pushes a screen for another view', () => {
    const { views, transitions } = run(OPEN)
    expect(views).toEqual(['chats', 'a', 'todo:ABC-1'])
    expect(transitions).toEqual(['none', 'push', 'push'])
  })

  it('drops what was ahead when it pushes', () => {
    const { views } = run([...OPEN, ['POP', '/', 0, { key: '0:/' }], ['PUSH', '/cron', 1]])
    expect(views).toEqual(['chats', 'app:cron:/cron'])
  })

  it('keeps one screen when the view on top is pushed again, and one back leaves it', () => {
    const { views, stack, last } = run([...OPEN, ['PUSH', '/todos/ABC-1', 3]])
    expect(views).toEqual(['chats', 'a', 'todo:ABC-1'])
    expect(last).toBe('none')
    expect(stack.at(-1)!.entries).toHaveLength(2)
    expect(stepsBack(stack)).toBe(2)
  })

  it('steps between the two entries of one screen without popping it', () => {
    const twice: Step[] = [...OPEN, ['PUSH', '/todos/ABC-1', 3]]
    const { stack, last } = run([...twice, ['POP', '/todos/ABC-1', 2]])
    expect(last).toBe('none')
    expect(stack.at(-1)!.entries).toHaveLength(1)
  })

  it('goes straight to the target however many screens are above it', () => {
    const { views, last } = run([...OPEN, ['POP', '/', 0, { key: '0:/' }]])
    expect(views).toEqual(['chats'])
    expect(last).toBe('pop')
  })

  it('pushes on a POP ahead, which is a browser\'s Forward', () => {
    const { views, last } = run([...OPEN, ['POP', '/?session=a', 1], ['POP', '/todos/ABC-1', 2]])
    expect(views).toEqual(['chats', 'a', 'todo:ABC-1'])
    expect(last).toBe('push')
  })

  it('makes an entry it does not know the bottom screen', () => {
    const { views, last } = run([['POP', '/?session=a', 3], ['POP', '/cron', 1]])
    expect(views).toEqual(['app:cron:/cron'])
    expect(last).toBe('none')
    // The same index under another key is another entry.
    expect(run([...OPEN, ['POP', '/logs', 1, { key: 'other' }]]).views).toEqual(['app:logs:/logs'])
  })

  it('keeps the screen and its id on a replace of the same view', () => {
    const before = run(OPEN).stack
    const { stack, last } = run([['REPLACE', '/todos/ABC-1?tab=x', 2]], before)
    expect(stack.at(-1)!.id).toBe(before.at(-1)!.id)
    expect(last).toBe('none')
  })

  it('keeps the id when a composer adopts the chat it created', () => {
    const before = run([['POP', '/', 0], ['PUSH', '/', 1, { state: { screen: 'new:1' } }]]).stack
    const { stack, views } = run([['REPLACE', '/?session=made', 1, { adopt: true }]], before)
    expect(stack.at(-1)!.id).toBe(before.at(-1)!.id)
    expect(views).toEqual(['chats', 'made'])
  })

  it('puts a new screen in place for a replace with another view', () => {
    const before = run(OPEN).stack
    const { stack, views, last } = run([['REPLACE', '/cron', 2]], before)
    expect(views).toEqual(['chats', 'a', 'app:cron:/cron'])
    expect(stack.at(-1)!.id).not.toBe(before.at(-1)!.id)
    expect(last).toBe('none')
  })

  it('takes the top screen off for a replace with the view beneath it', () => {
    const before = run(OPEN).stack
    const { stack, views, last } = run([['REPLACE', '/?session=a&message=m', 2]], before)
    expect(views).toEqual(['chats', 'a'])
    expect(last).toBe('pop')
    expect(stack.at(-1)!.id).toBe(before[1]!.id)
    expect(screenLocation(stack.at(-1)!).search).toBe('?session=a&message=m')
    expect(stepsBack(stack)).toBe(2)
  })

  it('leaves the More sheet no screen, and makes the page its row replaces it with a pushed one', () => {
    const sheet = run([...OPEN, ['PUSH', '/more', 3]])
    expect(sheet.views).toEqual(['chats', 'a', 'todo:ABC-1'])
    expect(sheet.last).toBe('none')
    expect(screenLocation(sheet.stack.at(-1)!).pathname).toBe('/todos/ABC-1')
    const row = run([['REPLACE', '/cron', 3]], sheet.stack)
    expect(row.views).toEqual(['chats', 'a', 'todo:ABC-1', 'app:cron:/cron'])
    expect(row.last).toBe('push')
    expect(stepsBack(row.stack)).toBe(1)
    const shut = run([['POP', '/todos/ABC-1', 2]], sheet.stack)
    expect(shut.views).toEqual(sheet.views)
    expect(shut.last).toBe('none')
  })

  it('puts the chat list under a sheet opened cold', () => {
    const { stack, views } = run([['POP', '/more', 0]])
    expect(views).toEqual(['chats'])
    expect(screenLocation(stack[0]!).pathname).toBe('/')
    expect(run([['REPLACE', '/cron', 0]], stack).views).toEqual(['app:cron:/cron'])
  })
})

describe('gone screens', () => {
  const stack = run(OPEN).stack
  const without = markGone(stack, stack[1]!.id)

  it('are skipped on the way back', () => {
    expect(stepsBack(stack)).toBe(1)
    expect(stepsBack(without)).toBe(2)
    expect(live(without).has(stack[1]!.id)).toBe(false)
  })

  it('leave their entry to the screen a replace joins past them', () => {
    const before = run([['POP', '/', 0], ['PUSH', '/cron', 1], ['PUSH', '/?session=a', 2], ['PUSH', '/todos/ABC-1', 3]]).stack
    const joined = run([['REPLACE', '/cron?filter=z', 3]], markGone(before, before[2]!.id)).stack
    expect(joined.map((screen) => screen.view)).toEqual(['chats', 'app:cron:/cron'])
    expect(stepsBack(joined)).toBe(3)
    const back = run([['POP', '/?session=a', 2]], joined)
    expect(back.views).toEqual(['chats', 'app:cron:/cron'])
    expect(back.stack[1]!.id).toBe(before[1]!.id)
    expect(screenLocation(back.stack[1]!).pathname).toBe('/cron')
    expect(stepsBack(back.stack)).toBe(2)
  })

  it('are still drawn while on top', () => {
    expect(live(markGone(stack, stack[2]!.id)).has(stack[2]!.id)).toBe(true)
  })

  it('leave no step back when nothing is under them', () => {
    expect(stepsBack(markGone(stack.slice(0, 2), stack[0]!.id))).toBe(0)
  })
})

describe('live', () => {
  const deep: Step[] = [['POP', '/', 0], ...['a', 'b', 'c', 'd', 'e'].map((id, i): Step => ['PUSH', `/?session=${id}`, i + 1])]
  const mounted = (stack: Stack) => stack.filter((screen) => live(stack).has(screen.id)).map((screen) => screen.view)

  it('mounts the top screen, three under it and the chat list at the bottom', () => {
    expect(mounted(run(deep).stack)).toEqual(['chats', 'b', 'c', 'd', 'e'])
  })

  it('mounts no bottom screen that is not a list', () => {
    const steps: Step[] = [['POP', '/cron', 0], ...deep.slice(1)]
    expect(mounted(run(steps).stack)).toEqual(['b', 'c', 'd', 'e'])
  })

  it('mounts a view shown twice once, for its uppermost screen', () => {
    const { stack } = run([['POP', '/', 0], ['PUSH', '/?session=a', 1], ['PUSH', '/?session=b', 2], ['PUSH', '/?session=a', 3]])
    expect(mounted(stack)).toEqual(['chats', 'b', 'a'])
    expect(live(stack).has(stack[1]!.id)).toBe(false)
    expect(live(stack).has(stack[3]!.id)).toBe(true)
  })

  it('mounts no covered screen with the view of one still sliding out, and always the top one', () => {
    const { stack } = run([['POP', '/', 0], ['PUSH', '/?session=a', 1], ['PUSH', '/?session=b', 2], ['PUSH', '/?session=a', 3]])
    const leaving = stack[3]!
    expect([...live(stack.slice(0, 3), leaving)].sort()).toEqual([stack[0]!.id, stack[2]!.id].sort())
    expect(live(stack.slice(0, 2), leaving).has(stack[1]!.id)).toBe(true)
  })
})

describe('settle', () => {
  it('changes what a screen renders and not which entry it is', () => {
    const stack = run(OPEN).stack
    const settled = settle(stack, stack[1]!.id, locationOf('/?session=a&message=m', null, 'fresh'))
    expect(screenLocation(settled[1]!).search).toBe('?session=a&message=m')
    const back = run([['POP', '/?session=a', 1]], settled)
    expect(back.views).toEqual(['chats', 'a'])
    expect(back.last).toBe('pop')
    expect(screenLocation(back.stack.at(-1)!).key).toBe('fresh')
  })
})

describe('holds', () => {
  const held = (shown: string, asked: string) => holds(locationOf(shown), locationOf(asked))

  it('is whether a screen already shows everything an address asks for', () => {
    expect(held('/cron', '/cron')).toBe(true)
    expect(held('/cron?filter=enabled', '/cron')).toBe(true)
    expect(held('/?session=a&message=m', '/?session=a')).toBe(true)
    expect(held('/?session=a', '/?session=a&message=m')).toBe(false)
    expect(held('/todos/b/everything', '/todos/b/dept')).toBe(false)
    expect(held('/notes/n/x', '/notes/n/x#part')).toBe(false)
    expect(held('/', '/?open=file')).toBe(false)
  })
})

describe('parentsOf', () => {
  const bar = ['/', '/todos', '/calendar', '/more']

  it('puts a thing over its list, and anything else over the chat list', () => {
    expect(parentsOf('/?session=a', bar)).toEqual(['/'])
    expect(parentsOf('/notes/n/today', bar)).toEqual(['/', '/notes'])
    expect(parentsOf('/cron/job-1', bar)).toEqual(['/', '/cron'])
    expect(parentsOf('/settings/appearance', bar)).toEqual(['/', '/settings'])
    expect(parentsOf('/settings/apps?webhooks=x', bar)).toEqual(['/', '/settings', '/settings/apps'])
    expect(parentsOf('/memory?entry=one', bar)).toEqual(['/', '/memory'])
    expect(parentsOf('/logs', bar)).toEqual(['/'])
    expect(parentsOf('/', bar)).toEqual([])
  })

  it('stops at the first address on the bottom bar, which is the bottom screen', () => {
    expect(parentsOf('/todos/ABC-1', bar)).toEqual(['/todos'])
    expect(parentsOf('/todos/ABC-1?view=board', bar)).toEqual(['/todos', '/todos/ABC-1'])
    expect(parentsOf('/todos/ABC-1', ['/'])).toEqual(['/', '/todos'])
    expect(parentsOf('/notes/n/today', ['/', '/notes'])).toEqual(['/notes'])
  })

  it('puts nothing under a place on the bar', () => {
    expect(parentsOf('/todos', bar)).toEqual([])
    expect(parentsOf('/todos/b/attention', bar)).toEqual([])
    expect(parentsOf('/calendar', bar)).toEqual([])
  })
})
