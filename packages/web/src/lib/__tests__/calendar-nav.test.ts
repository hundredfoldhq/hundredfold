import { describe, expect, it } from 'vitest'
import { staticPagesFor } from '@/components/global-search/static-pages'
import { navigationFor } from '../nav'

const hrefs = (items: { href: string }[]) => items.map((item) => item.href)
// Which other pages there are is the app's business: these cases only say where Calendar and Notes sit among them.
const OTHER_PAGES = hrefs(navigationFor(false).items).filter((href) => !['/', '/todos', '/calendar', '/notes'].includes(href))

describe('navigation with the calendar and Notes switches', () => {
  it.each([
    { notes: false, calendar: false, items: ['/', '/todos'], bar: ['/', '/todos', '/more'], inMore: [] },
    { notes: true, calendar: false, items: ['/', '/todos', '/notes'], bar: ['/', '/todos', '/notes', '/more'], inMore: [] },
    { notes: false, calendar: true, items: ['/', '/todos', '/calendar'], bar: ['/', '/todos', '/calendar', '/more'], inMore: [] },
    { notes: true, calendar: true, items: ['/', '/todos', '/calendar', '/notes'], bar: ['/', '/todos', '/calendar', '/more'], inMore: ['/notes'] },
  ])('notes $notes, calendar $calendar', ({ notes, calendar, items, bar, inMore }) => {
    const navigation = navigationFor(notes, calendar)
    expect(hrefs(navigation.items)).toEqual([...items, ...OTHER_PAGES])
    expect(hrefs(navigation.mobileItems)).toEqual(bar)
    expect(hrefs(navigation.overflowItems)).toEqual([...inMore, ...OTHER_PAGES])
    expect(navigation.overflowHrefs).toEqual(hrefs(navigation.overflowItems))
  })

  it('gives the command palette the Calendar page only when it is on', () => {
    const pages = (calendar: boolean) => staticPagesFor(false, calendar).map((page) => page.href)
    expect(pages(true)).toContain('/calendar')
    expect(pages(false)).not.toContain('/calendar')
  })

  it('leaves the calendar out unless it is asked for', () => {
    expect(navigationFor(false)).toEqual(navigationFor(false, false))
  })
})
