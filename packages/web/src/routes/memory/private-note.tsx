/* Who reads the private store the page is showing. A personal store says where its agents are chosen. */
import { ShareBoardButton } from "@/components/people/share-board-button"
import { Lock } from "@/components/ui/icon"
import type { MemoryStoreWire } from "@/lib/memory-api"

/** The viewer's own personal store: its board's one person, whom the gateway answers as its owner. */
const isOwnPersonal = (store: MemoryStoreWire): boolean => store.kind === "personal" && store.role === "owner"

export function PrivateNote({ store, member }: { store: MemoryStoreWire; member: boolean }) {
  return (
    <div className="mem-note">
      <Lock size={16} aria-hidden />
      {isOwnPersonal(store) ? (
        <p>
          <strong>This is your personal store.</strong> Only you, your own agents and any agent given access to your personal
          board can read it. Agents working for you can file things here without seeing what is in it.{" "}
          <ShareBoardButton
            asText department={store.id.slice("board:".length)} mode={member ? "member" : "operator"} people={false} employees personal
          />
        </p>
      ) : (
        <p><strong>{store.name} is a private board.</strong> Only the people and agents on it can read this store.</p>
      )}
    </div>
  )
}
