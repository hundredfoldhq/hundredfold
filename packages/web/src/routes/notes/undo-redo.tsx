/**
 * Undo and Redo as buttons, for where there is no keyboard to do either by: the editor has keys only. The page that
 * holds the editor places it.
 */
import { useCallback, useSyncExternalStore } from "react"
import { useCoarsePointer } from "@/components/edge-back/use-coarse-pointer"
import { Button } from "@/components/ui/button"
import { Redo2, Undo2 } from "@/components/ui/icon"
import type { NoteEditor } from "@/lib/notes-editor"

type History = Pick<NoteEditor, "undo" | "redo" | "canUndo" | "canRedo" | "onHistory">

export function NoteUndoRedo({ editor }: { editor: History | null }) {
  const touch = useCoarsePointer()
  const subscribe = useCallback((changed: () => void) => editor?.onHistory(changed) ?? (() => {}), [editor])
  const canUndo = useSyncExternalStore(subscribe, () => editor?.canUndo() ?? false)
  const canRedo = useSyncExternalStore(subscribe, () => editor?.canRedo() ?? false)
  if (!touch || !editor) return null
  return (
    <div className="flex gap-1">
      {([
        ["Undo", Undo2, canUndo, editor.undo],
        ["Redo", Redo2, canRedo, editor.redo],
      ] as const).map(([name, Icon, can, act]) => (
        <Button
          key={name}
          variant="ghost"
          size="icon-lg"
          aria-label={name}
          disabled={!can}
          // Pressing one must not take the caret out of the note, or the keyboard would close.
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => act()}
        >
          <Icon />
        </Button>
      ))}
    </div>
  )
}
