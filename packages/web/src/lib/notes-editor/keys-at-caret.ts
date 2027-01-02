/**
 * A key acts where the caret is. Only inside this note's words: not while composing, on the canvas only in words being
 * written, and never for a field or an app that stands in the note.
 */
import { DocModeProvider } from '@blocksuite/affine/shared/services'
import { LifeCycleWatcher, TextSelection, type BlockStdScope } from '@blocksuite/affine/std'
import { GfxControllerIdentifier } from '@blocksuite/affine/std/gfx'
import { INLINE_ROOT_ATTR, type InlineRootElement } from '@blocksuite/affine/std/inline'

/** The keys that move the caret, and those that are pressed only to change another. */
const MOVES = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'])
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta'])

const source = (event: Event) => event.composedPath()[0]

/** Text that can be typed into, and not a control that stands among it. */
const writable = (at: EventTarget | undefined): at is Element =>
  at instanceof Element && (at.closest('[contenteditable]')?.getAttribute('contenteditable') ?? 'false') !== 'false'

const lineOf = (node: Node) => (node instanceof Element ? node : node.parentElement)?.closest<InlineRootElement>(`[${INLINE_ROOT_ATTR}]`)

/** The words' own part of the note takes keys: on the canvas, only where words are being written. */
const takesKeys = (std: BlockStdScope, at: EventTarget | undefined): at is Element =>
  writable(at) && std.host.contains(at) &&
  (std.get(DocModeProvider).getEditorMode() !== 'edgeless' || std.get(GfxControllerIdentifier).selection.editing)

/** The browser's caret or selection, where it is in the words this key or input is for. */
function caretFor(std: BlockStdScope, event: Event): Range | undefined {
  const at = source(event)
  const selected = document.getSelection()
  if (!takesKeys(std, at) || !selected?.rangeCount) return
  const range = selected.getRangeAt(0)
  const lines = [lineOf(range.startContainer), lineOf(range.endContainer)]
  const ours = lines.every((line) => line?.closest('editor-host') === std.host)
  return ours && lines.some((line) => at.contains(line!) || line!.contains(at)) ? range : undefined
}

/** Within one line, which says for itself where its caret is. */
function followInLine(line: InlineRootElement, range: Range): void {
  const editor = line.inlineEditor
  const caret = editor?.toInlineRange(range)
  if (!caret) return
  const known = editor!.getInlineRange()
  if (caret.index !== known?.index || caret.length !== known.length) editor!.setInlineRange(caret)
}

/** Puts the editor's selection where the browser's is, if it is not there. */
function follow(std: BlockStdScope, range: Range): void {
  const line = lineOf(range.startContainer)!
  if (line === lineOf(range.endContainer)) return followInLine(line, range)
  const across = std.range.rangeToTextSelection(range)
  if (across && !std.selection.find(TextSelection)?.equals(across)) std.selection.setGroup('note', [across])
}

/** Brings the editor's selection to the caret the event is for, if there is one. */
function act(std: BlockStdScope, event: Event): boolean {
  const range = caretFor(std, event)
  if (range) follow(std, range)
  return !!range
}

/**
 * A press is answered as it is let go, ahead of any key. A key that moves the caret is the browser's to answer, and
 * what comes after it, or after words composed, starts from where that left the caret.
 */
export class KeysAtCaret extends LifeCycleWatcher {
  static override readonly key = 'note-keys-at-caret'

  private stop: (() => void) | undefined

  override mounted(): void {
    const { std } = this
    // Set by a key that moves the caret, until the editor has its own selection there.
    let walked = false
    // Set by words composed, until the next key.
    let composed = false
    let last = std.selection.find(TextSelection)

    const due = (event: Event) => {
      if ((walked || composed) && act(std, event)) walked = composed = false
    }
    const key = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229 || MODIFIERS.has(event.key)) return
      // Setting a selection would turn round one that such a key is widening.
      if (!MOVES.has(event.key)) due(event)
      else if (caretFor(std, event)) walked = true
    }
    // A keyboard on a screen may say what it does only here.
    const input = (event: Event) => {
      const { isComposing, inputType } = event as InputEvent
      if (!isComposing && !inputType.includes('Composition')) due(event)
    }
    const released = (event: Event) => {
      if (act(std, event)) walked = composed = false
    }
    const ended = () => { composed = true }
    const selected = std.selection.slots.changed.subscribe(() => {
      const now = std.selection.find(TextSelection)
      if (now && now !== last) walked = false
      last = now
    })

    // Keys are heard ahead of everything else, and a release after it.
    window.addEventListener('keydown', key, { capture: true })
    window.addEventListener('beforeinput', input, { capture: true })
    window.addEventListener('compositionend', ended, { capture: true })
    window.addEventListener('mouseup', released)
    this.stop = () => {
      window.removeEventListener('keydown', key, { capture: true })
      window.removeEventListener('beforeinput', input, { capture: true })
      window.removeEventListener('compositionend', ended, { capture: true })
      window.removeEventListener('mouseup', released)
      selected.unsubscribe()
    }
  }

  override unmounted(): void {
    this.stop?.()
  }
}
