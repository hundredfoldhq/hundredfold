import { describe, expect, it } from 'vitest'
import { hasTodosOpenIntent, hasViewOpenParam, TODOS_TAB_HREF, viewOpenIntent, viewTabHref, withoutOpenIntent, withoutViewIntent } from '../todos-tab-entry'

describe('the Todos tab link', () => {
  it('is the chat route with the one-shot parameter', () => {
    expect(TODOS_TAB_HREF).toBe('/?open=todos')
    expect(hasTodosOpenIntent(new URL(TODOS_TAB_HREF, 'http://x').search)).toBe(true)
  })

  it('is an intent only for the Todos value', () => {
    expect(hasTodosOpenIntent('')).toBe(false)
    expect(hasTodosOpenIntent('?open=other')).toBe(false)
    expect(hasTodosOpenIntent('?session=a&open=todos')).toBe(true)
  })

  it('is dropped from the address and nothing else is', () => {
    expect(withoutOpenIntent('?open=todos')).toBe('')
    expect(withoutOpenIntent('?session=a&open=todos&x=1')).toBe('?session=a&x=1')
    expect(withoutOpenIntent('?session=a')).toBe('?session=a')
  })
})

describe('the view tab link parts', () => {
  const file = { url: '/api/files/a', name: 'a b.png' }

  it('reads the file back, re-checked, and only for the view value', () => {
    expect(viewOpenIntent(new URL(viewTabHref(file), 'http://x').search)).toEqual(file)
    expect(viewOpenIntent('?open=todos&src=/api/files/a')).toBeNull()
    expect(viewOpenIntent('?open=view')).toBeNull()
    expect(viewOpenIntent('?open=view&src=//evil.example/api/files/a')).toBeNull()
    expect(viewOpenIntent('?open=view&src=/api/files/../x')).toBeNull()
    expect(hasViewOpenParam('?open=view&src=garbage')).toBe(true)
    expect(hasViewOpenParam('?open=todos')).toBe(false)
  })

  it('is dropped with its parameters, and nothing else is', () => {
    expect(withoutViewIntent(new URL(viewTabHref(file), 'http://x').search)).toBe('')
    expect(withoutViewIntent('?session=a&open=view&src=%2Fapi%2Ffiles%2Fa&name=x&x=1')).toBe('?session=a&x=1')
  })
})
