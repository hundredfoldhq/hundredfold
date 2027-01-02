// A board member's Notes (specs/025-notes-canvas, US7): the list beside tabs and panes that hold notes alone, on the same
// layout, strips and note screens the operator's workspace has. Nothing of chats, consoles or the rail comes with it.
import { Suspense, useEffect, useMemo, useRef } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { CommandDispatcher } from "@/components/command-dispatcher"
import { DocView } from "@/components/chat/doc-view"
import { PageLayout } from "@/components/page-layout"
import { ShellSectionProvider, NOTES_SECTION, type ShellSection } from "@/components/shell/shell-section"
import { TabHostContext, TabStateContext, type TabHost } from "@/components/shell/tabs/tab-state"
import { useGateway } from "@/hooks/use-gateway"
import { useMember } from "@/hooks/use-principal"
import { SplitChatGrid, SplitDropOverlay, SplitGridContext, useSplitGridAdd } from "@/routes/chat/layout"
import { focusedTab } from "@/routes/chat/layout/route-tab"
import { paneKeysFromLayout } from "@/routes/chat/layout/split-layout"
import { parseDocTabId } from "@/routes/chat/layout/tab-kind"
import { useSplitWorkingSet, type LayoutStore } from "@/routes/chat/layout/use-split-working-set"
import { useChatViewport } from "@/routes/chat/use-chat-viewport"
import { usePhoneStrip } from "@/routes/chat/use-mobile-session-tabs"
import { useRouteTabs } from "@/routes/chat/use-route-tabs"
import { NotesSidebar } from "@/routes/notes/chunks"
import { useForgetLostNotes } from "./use-forget-lost-notes"
import { useMemberNoteCommands } from "./use-member-note-commands"

type Workspace = ReturnType<typeof useSplitWorkingSet>

/** A member's workspace holds no chats, so it has none to wait for before it restores its tabs. */
const NO_CHATS: Array<{ id?: unknown }> = []
const NOTHING = () => {}

/** Where a member's tabs are kept: apart from the operator's layout, and from another account's on the same browser. */
function storeOf(userId: string): LayoutStore {
  return {
    getItem: (key) => window.localStorage.getItem(`${key}:${userId}`),
    setItem: (key, value) => window.localStorage.setItem(`${key}:${userId}`, value),
  }
}

/** The tabs and the address kept as one, as in the operator's workspace. */
function useAddressedTabs(workingSet: Workspace) {
  const location = useLocation()
  const navigate = useNavigate()
  const pendingNavRef = useRef<string | null | undefined>(undefined)
  useRouteTabs({ location, navigate, workingSet, listShown: false, pendingNavRef, keptChat: null, setKeptChat: NOTHING })
  // With the last tab closed, every note is shown again: it is what opens when no note is open (contracts/screens.md).
  const held = useRef(false)
  const empty = workingSet.split.layout.root === null
  useEffect(() => {
    if (!empty) held.current = true
    else if (held.current) {
      held.current = false
      void navigate("/notes", { replace: true })
    }
  }, [empty, navigate])
}

/** A note's tab may sit beside another, or be dragged from the list to where it should open. */
function Panes({ workingSet, width, height }: { workingSet: Workspace; width: number; height: number }) {
  const context = useMemo(() => ({ primaryPaneKey: "", committedSessionId: null, pickerPaneKey: null, viewport: { width, height } }), [height, width])
  const gridAdd = useSplitGridAdd(workingSet, null, NOTHING, context)
  const keys = paneKeysFromLayout(workingSet.split.layout)
  return (
    <div data-chat-grid-drop-surface data-chat-grid-drop-state={gridAdd.drop.active ? "eligible" : "idle"} {...gridAdd.drop.handlers} className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
      {keys.length > 0 && (
        <SplitGridContext.Provider value={{ split: workingSet.split, sessionForKey: gridAdd.sessionForKey }}>
          <SplitChatGrid sessionIds={keys} focusedId={null} width={width} height={height} onFocus={NOTHING} renderPane={() => null} />
        </SplitGridContext.Provider>
      )}
      <SplitDropOverlay placement={gridAdd.drop.placement} />
    </div>
  )
}

/** A phone draws the tab in front alone, under a row of every tab; its list is the Notes tab itself. */
function PhonePane({ workingSet }: { workingSet: Workspace }) {
  const { subscribe } = useGateway()
  const { layout } = workingSet.split
  const frontId = focusedTab(layout)?.tabId ?? null
  const strip = usePhoneStrip({
    enabled: true, layout, frontId, sessions: NO_CHATS, subscribe,
    onSelect: workingSet.split.show, onClose: workingSet.split.close, dropChat: NOTHING,
  })
  const doc = frontId ? parseDocTabId(frontId) : null
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {strip && <div data-member-note-tabs className="flex-none px-3 pb-1">{strip}</div>}
      <div className="relative flex min-h-0 flex-1 flex-col">{doc ? <DocView doc={doc} /> : null}</div>
    </div>
  )
}

/** What the note screens ask of the shell they are in: the list is always the sidebar's, where there is one. */
const SECTION: ShellSection = { section: NOTES_SECTION, notesOpen: true, pick: NOTHING, addressOf: (href) => href }

function NotesWorkspace({ userId }: { userId: string }) {
  const viewport = useChatViewport()
  const store = useMemo(() => storeOf(userId), [userId])
  const workingSet = useSplitWorkingSet(null, NO_CHATS, null, store)
  const { layout, show, keep } = workingSet.split
  useAddressedTabs(workingSet)
  useForgetLostNotes(workingSet)
  useMemberNoteCommands(workingSet, viewport.mobile)
  const focused = focusedTab(layout)?.tabId ?? null
  const host = useMemo<TabHost>(() => ({ focusedTabId: focused, setTabState: workingSet.setTabState, show, keep }), [focused, keep, show, workingSet.setTabState])
  return (
    <ShellSectionProvider value={SECTION}>
      <TabStateContext.Provider value={layout.tabState}>
        <TabHostContext.Provider value={host}>
          <PageLayout>
            <div data-member-notes className="flex h-full min-h-0">
              {viewport.mobile ? <PhonePane workingSet={workingSet} /> : (
                <>
                  <div className="flex w-[280px] flex-none flex-col overflow-hidden border-r border-[var(--separator)]">
                    <Suspense fallback={null}><NotesSidebar /></Suspense>
                  </div>
                  <Panes workingSet={workingSet} width={viewport.width} height={viewport.height} />
                </>
              )}
            </div>
            <CommandDispatcher />
          </PageLayout>
        </TabHostContext.Provider>
      </TabStateContext.Provider>
    </ShellSectionProvider>
  )
}

export default function MemberNotes() {
  const member = useMember()
  // Keyed, so that another account signed in on this page starts from its own tabs.
  return member ? <NotesWorkspace key={member.user.id} userId={member.user.id} /> : null
}
