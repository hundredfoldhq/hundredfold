import { TodoBoard } from "./board-page"
import { BoardTabContext } from "./board-tab"
import { BoardTabLocationProvider } from "./board-tab-location"

/** A board in a tab of its own (`board:`). Lazily loaded by DocView, so the chat pays for none of it until the tab
 *  opens. */
export default function BoardTabView({ tabId }: { tabId: string }) {
  return (
    <BoardTabContext.Provider value={tabId}>
      <BoardTabLocationProvider tabId={tabId}>
        <TodoBoard embedded />
      </BoardTabLocationProvider>
    </BoardTabContext.Provider>
  )
}
