import { describe, expect, it } from 'vitest'
import { imageTabId, imageTabTitle, isImageTabId, isImageTabUrl, parseImageTabId } from '../image-tab'
import { isChatTabId, isDocTabId, paneTabKind, parseDocTabId } from '../tab-kind'
import { appendSession, closeSession, createSplitLayout, groupOfSession, openDocTab, workingSetFromLayout } from '../split-layout'
import { paneTabItems } from '../pane-tab-ops'

const ref = { url: '/api/files/shot-1', name: 'tool-image.png' }
const tab = imageTabId(ref)

describe('an image tab id', () => {
  it('round-trips the picture address and name, whatever characters the name holds', () => {
    expect(parseImageTabId(tab)).toEqual(ref)
    const odd = { url: '/api/files/a-b_c', name: 'Screenshot & more #1?.png' }
    expect(parseImageTabId(imageTabId(odd))).toEqual(odd)
  })

  it('is its own kind of document tab, and no session id is ever one', () => {
    expect(isImageTabId(tab)).toBe(true)
    expect(isImageTabId('a')).toBe(false)
    expect(paneTabKind(tab)).toBe('image')
    expect(isDocTabId(tab)).toBe(true)
    expect(isChatTabId(tab)).toBe(false)
    expect(parseDocTabId(tab)).toEqual({ kind: 'image', image: ref })
  })

  it('names a registered gateway file by id and nothing else: any other address is refused', () => {
    expect(isImageTabUrl('/api/files/shot-1')).toBe(true)
    for (const url of ['https://example.com/a.png', 'javascript:alert(1)', '//example.com/x', '/api/files/../secret', '/api/files/a/b', '/api/files/a?inline=1', '/api/files/', '/etc/passwd']) {
      expect(isImageTabUrl(url)).toBe(false)
      expect(parseImageTabId(`image:${new URLSearchParams({ url, name: 'x' })}`)).toBeNull()
    }
    expect(parseImageTabId('image:name=x')).toBeNull()
    expect(parseImageTabId('a')).toBeNull()
  })

  it('is called by the picture name, else Image', () => {
    expect(imageTabTitle(ref)).toBe('tool-image.png')
    expect(parseImageTabId('image:url=%2Fapi%2Ffiles%2Fx')).toEqual({ url: '/api/files/x', name: 'Image' })
  })
})

describe('an image tab in the layout', () => {
  const layout = () => appendSession(createSplitLayout(['a'], 'a'), 'b')

  it('opens beside the chat that showed it, shown, without changing the working set', () => {
    const before = layout()
    const after = openDocTab(before, 'a', tab)
    expect(groupOfSession(after, 'a')!.tabs).toEqual(['a', tab])
    expect(groupOfSession(after, 'a')!.activeTab).toBe(tab)
    expect(workingSetFromLayout(after).sessionIds).toEqual(workingSetFromLayout(before).sessionIds)
  })

  it('opens once however many times it is asked for', () => {
    const once = openDocTab(layout(), 'a', tab)
    expect(groupOfSession(openDocTab(once, 'a', tab), 'a')!.tabs).toEqual(['a', tab])
  })

  it('shows in the strip with the image kind and the picture name', () => {
    const group = groupOfSession(openDocTab(layout(), 'a', tab), 'a')!
    expect(paneTabItems(group, () => undefined).find((item) => item.id === tab)).toEqual({ id: tab, kind: 'image', title: 'tool-image.png' })
  })

  it('closes with the chat it sat beside', () => {
    const closed = closeSession(openDocTab(layout(), 'a', tab), 'a')
    expect(groupOfSession(closed, tab)).toBeNull()
  })
})
