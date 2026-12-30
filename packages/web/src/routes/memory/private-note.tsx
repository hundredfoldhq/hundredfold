/* Who reads the private store the page is showing. A personal store says where its agents are chosen. */
import { ShareBoardButton } from "@/components/people/share-board-button"
import { Lock } from "@/components/ui/icon"
import type { MemoryStoreWire } from "@/lib/memory-api"

/** The viewer's own personal store: its board's one person, whom the gateway answers as its owner. */
const isOwnPersonal = (store: MemoryStoreWire): boolean => store.kind === "personal" && store.role === "owner"

/* It never says "only": an agent reads a private store for whoever it works for, and owner accounts that share the operator
 * share its personal board. */
export function PrivateNote({ store, member }: { store: MemoryStoreWire; member: boolean }) {
  return (
    <div className="mem-note">
      <Lock size={16} aria-hidden />
      {isOwnPersonal(store) ? (
        <p>
          <strong>This is your personal store.</strong> An agent working for you, such as one in a chat you start, can read it
          when it asks for it by name, and that chat is then private. So can any agent given access to your personal
          board{!member && ", and your own agents"}. Filing something here does not show an agent what is already in it.
          <ShareBoardButton
            asText department={store.id.slice("board:".length)} mode={member ? "member" : "operator"} people={false} employees personal
          />
        </p>
      ) : (
        <p><strong>{store.name} is a private board.</strong> Its people and agents can read this store, and so can agents working for those people.</p>
      )}
    </div>
  )
}
