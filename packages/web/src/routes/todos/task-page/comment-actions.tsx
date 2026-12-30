import { useEffect, useRef, useState, type KeyboardEvent } from "react"
import { Trash2 } from "@/components/ui/icon"
import { ignoreHeldKey } from "@/lib/held-key"

/* Reply, Edit and Delete directly under a comment's bubble. Delete asks first, in place. */

const BUTTON = "focus-outline inline-flex items-center rounded outline-none hover:text-[var(--text-primary)] disabled:opacity-50 max-[700px]:min-h-[34px]"
const DANGER = "focus-outline inline-flex items-center gap-1 rounded text-[var(--system-red)] outline-none hover:underline disabled:opacity-50 max-[700px]:min-h-[34px]"

export function CommentActions({ commentId, busy, onReply, onEditStart, onDelete }: {
  commentId: string
  busy?: boolean
  onReply?: () => void
  onEditStart?: () => void
  onDelete?: () => void
}) {
  const [confirming, setConfirming] = useState(false)
  return (
    <div className="flex gap-4 px-3.5 pt-1 text-[11.5px] font-medium text-[var(--text-secondary)]">
      {onReply && (
        <button type="button" data-testid={`activity-reply-${commentId}`} onClick={onReply} className={BUTTON}>
          Reply
        </button>
      )}
      {onEditStart && (
        <button
          type="button"
          data-testid={`activity-edit-start-${commentId}`}
          disabled={busy}
          onClick={() => {
            setConfirming(false)
            onEditStart()
          }}
          className={BUTTON}
        >
          Edit
        </button>
      )}
      {onDelete && <DeleteControl commentId={commentId} busy={busy} confirming={confirming} setConfirming={setConfirming} onDelete={onDelete} />}
    </div>
  )
}

/** Focus follows the swap: into the safe choice when the question opens, back onto the Delete
 *  trigger when it is dismissed. A confirmed delete tombstones the comment and unmounts the whole
 *  row, so nothing is left to refocus. */
function useSwapFocus(confirming: boolean) {
  const deleteRef = useRef<HTMLButtonElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const restoreRef = useRef(false)
  useEffect(() => {
    if (confirming) cancelRef.current?.focus()
    else if (restoreRef.current) {
      restoreRef.current = false
      deleteRef.current?.focus()
    }
  }, [confirming])
  return { deleteRef, cancelRef, restoreRef }
}

function escapeTo(event: KeyboardEvent, cancel: () => void) {
  if (event.key !== "Escape") return
  event.stopPropagation()
  cancel()
}

function DeleteControl({ commentId, busy, confirming, setConfirming, onDelete }: {
  commentId: string
  busy?: boolean
  confirming: boolean
  setConfirming: (confirming: boolean) => void
  onDelete: () => void
}) {
  const { deleteRef, cancelRef, restoreRef } = useSwapFocus(confirming)
  const cancel = () => {
    restoreRef.current = true
    setConfirming(false)
  }
  if (!confirming) {
    return (
      <button ref={deleteRef} type="button" data-testid={`activity-delete-${commentId}`} disabled={busy} onClick={() => setConfirming(true)} onKeyDownCapture={ignoreHeldKey} className={`ml-auto ${DANGER}`}>
        <Trash2 size={12} aria-hidden />
        Delete
      </button>
    )
  }
  return (
    <div
      role="group"
      aria-label="Confirm deleting this comment"
      data-testid={`activity-delete-confirm-${commentId}`}
      className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-x-3.5 gap-y-0.5"
      onKeyDownCapture={ignoreHeldKey}
      onKeyDown={(event) => escapeTo(event, cancel)}
    >
      <span role="alert" className="max-[700px]:basis-full max-[700px]:text-right">Delete this comment?</span>
      <button ref={cancelRef} type="button" data-testid={`activity-delete-cancel-${commentId}`} onClick={cancel} className={BUTTON}>
        Cancel
      </button>
      <button
        type="button"
        data-testid={`activity-delete-yes-${commentId}`}
        disabled={busy}
        onClick={() => {
          setConfirming(false)
          onDelete()
        }}
        className={`font-semibold ${DANGER}`}
      >
        <Trash2 size={12} aria-hidden />
        Delete
      </button>
    </div>
  )
}
