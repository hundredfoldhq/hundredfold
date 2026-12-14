import { describe, expect, it } from 'vitest'
import { isMalformedViewTabId, isViewTabId, parseViewTabId, viewTabId, viewTabTitle } from '../view-tab'
import { isChatTabId, isDocTabId, paneTabKind, parseDocTabId } from '../tab-kind'
import { appendSession, closeSession, createSplitLayout, groupOfSession, openDocTab, workingSetFromLayout } from '../split-layout'
import { paneTabItems } from '../pane-tab-ops'
import { restoreSplitLayout, serializeSplitLayout } from '../split-layout-storage'

const ref = { url: '/api/files/shot-1', name: 'tool-image.png' }
const tab = viewTabId(ref)

describe('a view tab id', () => {
  it('round-trips the file address and name, whatever characters the name holds', () => {
    expect(parseViewTabId(tab)).toEqual(ref)
    const odd = { url: '/api/files/a-b_c', name: 'Screenshot & more #1?.png' }
    expect(parseViewTabId(viewTabId(odd))).toEqual(odd)
    const attachment = { url: '/api/work-items/TSK-12/attachments/wia_0123456789ab', name: 'spec.pdf' }
    expect(parseViewTabId(viewTabId(attachment))).toEqual(attachment)
  })

  it('is its own kind of document tab, and no session id is ever one', () => {
    expect(tab.startsWith('view:')).toBe(true)
    expect(isViewTabId(tab)).toBe(true)
    expect(isViewTabId('a')).toBe(false)
    expect(paneTabKind(tab)).toBe('view')
    expect(isDocTabId(tab)).toBe(true)
    expect(isChatTabId(tab)).toBe(false)
    expect(parseDocTabId(tab)).toEqual({ kind: 'view', view: ref })
  })

  it('still opens a tab stored before the viewer took any file, as the old image: id, as a view tab', () => {
    const legacy = `image:${new URLSearchParams({ url: '/api/files/shot-1', name: 'tool-image.png' })}`
    expect(isViewTabId(legacy)).toBe(true)
    expect(paneTabKind(legacy)).toBe('view')
    expect(isDocTabId(legacy)).toBe(true)
    expect(parseDocTabId(legacy)).toEqual({ kind: 'view', view: ref })
    expect(parseViewTabId('image:url=%2Fapi%2Ffiles%2Fx')).toEqual({ url: '/api/files/x', name: 'Image' })
  })

  it('names a gateway file the recogniser accepts and nothing else: a forged id is refused', () => {
    for (const url of ['https://example.com/a.png', 'javascript:alert(1)', '//example.com/x', '/api/files/../secret', '/api/files/a/b', '/api/files/a?path=/etc/passwd', '/api/files/', '/etc/passwd', '/file?path=/etc/passwd', '/api/files/%2e%2e', '/api/work-items/TSK-1/attachments/a/../b']) {
      for (const prefix of ['view', 'image']) {
        const forged = `${prefix}:${new URLSearchParams({ url, name: 'x' })}`
        expect(parseViewTabId(forged), forged).toBeNull()
        expect(parseDocTabId(forged), forged).toBeNull()
        expect(isMalformedViewTabId(forged), forged).toBe(true)
      }
    }
    expect(parseViewTabId('view:name=x')).toBeNull()
    expect(parseViewTabId('a')).toBeNull()
    expect(isMalformedViewTabId(tab)).toBe(false)
    expect(isMalformedViewTabId('a')).toBe(false)
  })

  it('takes the byte route\'s own query on the way in and stores the bare address', () => {
    expect(parseViewTabId(`view:${new URLSearchParams({ url: '/api/files/x?inline=1', name: 'x.png' })}`)).toEqual({ url: '/api/files/x', name: 'x.png' })
  })

  it('is called by the file name, else File (Image for an old picture tab)', () => {
    expect(viewTabTitle(ref)).toBe('tool-image.png')
    expect(parseViewTabId('view:url=%2Fapi%2Ffiles%2Fx')).toEqual({ url: '/api/files/x', name: 'File' })
  })
})

describe('a view tab in the layout', () => {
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

  it('shows in the strip with the view kind and the file name', () => {
    const group = groupOfSession(openDocTab(layout(), 'a', tab), 'a')!
    expect(paneTabItems(group, () => undefined).find((item) => item.id === tab)).toEqual({ id: tab, kind: 'view', icon: 'view', title: 'tool-image.png' })
  })

  it('closes with the chat it sat beside', () => {
    const closed = closeSession(openDocTab(layout(), 'a', tab), 'a')
    expect(groupOfSession(closed, tab)).toBeNull()
  })
})

describe('a stored layout holding view tabs', () => {
  const stored = (tabs: string[]) => JSON.stringify({ version: 1, root: { type: 'group', id: 'g1', tabs, activeTab: tabs[0] }, nextId: 2 })

  it('keeps a view tab, and an image tab stored before the viewer took any file, which still opens as a view tab', () => {
    const legacy = `image:${new URLSearchParams({ url: '/api/files/old-shot', name: 'old.png' })}`
    const layout = restoreSplitLayout(stored(['a', tab, legacy]))
    expect(groupOfSession(layout, tab)).not.toBeNull()
    expect(groupOfSession(layout, legacy)).not.toBeNull()
    expect(parseDocTabId(legacy)).toEqual({ kind: 'view', view: { url: '/api/files/old-shot', name: 'old.png' } })
  })

  it('drops a forged view or image tab rather than keeping a tab that names something the viewer refuses', () => {
    const forged = ['view', 'image'].map((prefix) => `${prefix}:${new URLSearchParams({ url: 'https://evil.example/x', name: 'x' })}`)
    const traversal = `view:${new URLSearchParams({ url: '/api/files/../../etc/passwd', name: 'x' })}`
    const layout = restoreSplitLayout(stored(['a', ...forged, traversal]))
    for (const id of [...forged, traversal]) expect(groupOfSession(layout, id)).toBeNull()
    expect(groupOfSession(layout, 'a')).not.toBeNull()
    expect(serializeSplitLayout(layout)).not.toContain('evil.example')
  })
})
