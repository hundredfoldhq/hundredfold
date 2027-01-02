import { useCallback, useEffect, useMemo, useState } from 'react'
import { DocView } from '@/components/chat/doc-view'
import { docViewTestId } from '@/components/chat/doc-view-test-id'
import { FileLinkSessionContext } from '@/components/chat/file-link-session-context'
import { MobileTabBar } from '@/components/chat/mobile-tab-bar'
import { ScreenStandInContext, usePhoneScreen } from '@/components/phone-stack/phone-screen'
import { InTab } from '@/components/shell/in-tab'
import { parseAppTabId, pushedViewParams } from '@/components/shell/tabs/app-tabs'
import { tabTitle } from '@/components/shell/tabs/registry'
import { TabStateContext } from '@/components/shell/tabs/tab-state'
import { runCommand } from '@/lib/commands'
import { setTodosTabFocused } from '@/lib/todos-tab-focus'
import { cn } from '@/lib/utils'
import { ChatHeaderMenu } from '@/routes/chat/chat-header-menu'
import type { DocTabRef } from '@/routes/chat/layout/tab-kind'
import { useBoardTabNames } from '@/routes/todos/board/board-tab-name'
import { OVER_BOTTOM_BAR, PhoneNavBar, UNDER_NAV_BAR } from './phone-nav-bar'
import { standInFor } from './screen-stand-in'

export interface DocScreenProps {
  doc: DocTabRef
  tabId: string
  /** What the address says of the view: a page's section or query, a custom app's path. */
  state: unknown
  search: string
}

const nothing = (): void => {}

/** The menu of a screen that is no chat: the search, which the chat's menu carries too. */
function DocMenu() {
  const [open, setOpen] = useState(false)
  const search = useCallback(() => { setOpen(false); runCommand('quick-open') }, [])
  return (
    <ChatHeaderMenu
      open={open}
      onOpenChange={setOpen}
      selectedId={null}
      sessionMeta={null}
      openGlobalSearch={search}
      effectiveViewMode="chat"
      cliModeAvailable={false}
      viewSwitchLocked={false}
      cliTitle={undefined}
      onDuplicate={nothing}
      duplicatePending={false}
      onArchive={nothing}
      onUnarchive={nothing}
      onCopyToClipboard={nothing}
      onShareDebugLog={nothing}
      onClearDebugLog={nothing}
      onDeleteSession={nothing}
    />
  )
}

/** Whether the view draws its own top, with its own back control: the calendar, a Todo, a page's pushed view. */
function headsItself(doc: DocTabRef, search: string): boolean {
  if (doc.kind === 'calendar' || doc.kind === 'todo') return true
  if (doc.kind !== 'app') return false
  const ref = parseAppTabId(doc.tabId)
  return ref !== null && pushedViewParams(ref, search).length > 0
}

/** What lives outside the page (the voice assistant's snapshot) is told when the Todos board is in front. */
function TodosInFront() {
  useEffect(() => {
    setTodosTabFocused(true)
    return () => setTodosTabFocused(false)
  }, [])
  return null
}

/** Every view that is neither a list nor a chat: the document's own body under the screen's header. */
export function DocScreen({ doc, tabId, state, search }: DocScreenProps) {
  const screen = usePhoneScreen()!
  const own = headsItself(doc, search)
  const bottom = screen.depth === 0
  const states = useMemo(() => (state ? { [tabId]: state } : {}), [tabId, state])
  const named = useBoardTabNames([tabId])
  const title = named({ id: tabId, title: tabTitle(tabId, state) }).title
  const standIn = standInFor(doc, own, screen)
  return (
    <div data-shell="sheet" className="relative flex h-full min-h-0 flex-col">
      {own ? null : <PhoneNavBar title={title} menu={<DocMenu />} />}
      <div
        data-testid="phone-screen-doc"
        data-doc-pane-kind={doc.kind}
        className={cn('flex min-h-0 flex-1 flex-col', !own && UNDER_NAV_BAR, bottom ? OVER_BOTTOM_BAR : !own && 'pb-[var(--safe-bottom)]')}
      >
        <div data-testid={docViewTestId(doc)} className={cn('relative flex min-h-0 flex-1 flex-col', !own && '[--safe-top:0px]')}>
          <FileLinkSessionContext.Provider value={doc.kind === 'file' ? doc.file.sessionId : null}>
            <TabStateContext.Provider value={states}>
              <InTab>
                <ScreenStandInContext.Provider value={standIn}>
                  <DocView doc={doc} />
                </ScreenStandInContext.Provider>
              </InTab>
            </TabStateContext.Provider>
          </FileLinkSessionContext.Provider>
        </div>
      </div>
      {bottom ? <MobileTabBar swaps /> : null}
      {screen.top && doc.kind === 'todos' ? <TodosInFront /> : null}
    </div>
  )
}
