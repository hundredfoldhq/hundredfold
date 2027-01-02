/**
 * A key acts where the caret is. Only inside this note's words: not while composing, on the canvas only in words being
 * written, and never for a field or an app that stands in the note.
 */
import { IS_MAC } from '@blocksuite/affine/global/env'
import { DocModeProvider } from '@blocksuite/affine/shared/services'
import { LifeCycleWatcher, TextSelection, type BlockStdScope } from '@blocksuite/affine/std'
import { GfxControllerIdentifier } from '@blocksuite/affine/std/gfx'
import { INLINE_ROOT_ATTR, type InlineRootElement } from '@blocksuite/affine/std/inline'

/** The keys that move the caret, and those that are pressed only to change another. */
const MOVES = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'])
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta'])
/** A Mac moves the caret with Control and these too. */
const MAC_MOVES = new Set(['a', 'b', 'e', 'f', 'n', 'p'])

const movesCaret = ({ key, ctrlKey }: KeyboardEvent): boolean => MOVES.has(key) || (IS_MAC && ctrlKey && MAC_MOVES.has(key.toLowerCase()))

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
  if (!std.host.contains(range.commonAncestorContainer)) return
  // One end is enough: a selection dragged out of the words ends past them.
  const lines = [lineOf(range.startContainer), lineOf(range.endContainer)]
  return lines.some((line) => line && (at.contains(line) || line.contains(at))) ? range : undefined
}

/** Has the editor read the browser's selection itself: it keeps which way one was made, and what is highlighted. */
const read = (): boolean => document.dispatchEvent(new Event('selectionchange'))

function backwards(range: Range): boolean {
  const selected = document.getSelection()!
  return !range.collapsed && selected.focusNode === range.startContainer && selected.focusOffset === range.startOffset
}

/** Within one line, which says for itself where its caret is. */
function followInLine(line: InlineRootElement, range: Range, asMade: boolean): void {
  const editor = line.inlineEditor
  const caret = editor?.toInlineRange(range)
  if (!caret) return
  const known = editor!.getInlineRange()
  if (caret.index === known?.index && caret.length === known.length) return
  // Setting a selection would make it run forwards.
  if (asMade && backwards(range)) read()
  else editor!.setInlineRange(caret)
}

/**
 * Puts the editor's selection where the browser's is, if it is not there. `asMade`: which way it was made is kept, by
 * leaving a backwards one to the editor to read. That takes a moment, which a key about to act does not give.
 */
function follow(std: BlockStdScope, range: Range, asMade: boolean): void {
  const line = lineOf(range.startContainer)
  if (line && line === lineOf(range.endContainer)) return followInLine(line, range, asMade)
  const across = std.range.rangeToTextSelection(range)
  const known = std.selection.find(TextSelection)
  if (across ? known?.equals(across) : !known) return
  // Where the browser's is in no place the editor can name, it must not go on with another.
  if (!across || (asMade && backwards(range))) read()
  else std.selection.setGroup('note', [across])
}

/** Brings the editor's selection to the caret the event is for, if there is one. */
function act(std: BlockStdScope, event: Event, asMade = false): boolean {
  const range = caretFor(std, event)
  if (range) follow(std, range, asMade)
  return !!range
}

/**
 * A press that began in the words is answered as it is let go, and looked at again ahead of the next key, since letting
 * go is not always the last a press has to say. A key that moves the caret leaves it to the key after, as words composed
 * do.
 */
export class KeysAtCaret extends LifeCycleWatcher {
  static override readonly key = 'note-keys-at-caret'

  /** Set by a press or a key that moves the caret, until the editor has its own selection there. */
  private moved = false
  /** Set by words composed, until the next key. */
  private composed = false
  /** A press is under way that began in the words. */
  private pressing = false
  private stop: (() => void) | undefined

  /** A selection just made keeps its direction: a key with Shift may widen it next. */
  private readonly released = (event: Event) => {
    act(this.std, event, true)
  }

  private readonly due = (event: Event) => {
    if ((this.moved || this.composed) && act(this.std, event)) this.moved = this.composed = false
  }

  private readonly pressedKey = (event: Event) => {
    const { isComposing, keyCode, key } = event as KeyboardEvent
    if (isComposing || keyCode === 229 || MODIFIERS.has(key)) return
    // A key that moves the caret goes on from where the last one left it, and needs nothing set.
    if (!movesCaret(event as KeyboardEvent)) this.due(event)
    else if (caretFor(this.std, event)) this.moved = true
  }

  /** A keyboard on a screen may say what it does only here. */
  private readonly input = (event: Event) => {
    const { isComposing, inputType } = event as InputEvent
    if (!isComposing && !inputType.includes('Composition')) this.due(event)
  }

  private readonly pressed = (event: Event) => {
    const at = source(event)
    this.pressing = writable(at) && this.std.host.contains(at)
  }

  /** Wherever it is let go, which may be past the words it selected. */
  private readonly letGo = () => {
    if (this.pressing) this.moved = true
    this.pressing = false
  }

  private readonly composedWords = () => {
    this.composed = true
  }

  override mounted(): void {
    const { selection } = this.std
    let last = selection.find(TextSelection)
    const selected = selection.slots.changed.subscribe(() => {
      const now = selection.find(TextSelection)
      if (now && now !== last) this.moved = false
      last = now
    })
    // All of it is heard ahead of everything else, but for the answer to a press, which comes after.
    const ahead = { keydown: this.pressedKey, beforeinput: this.input, compositionend: this.composedWords, mousedown: this.pressed, mouseup: this.letGo }
    for (const [type, heard] of Object.entries(ahead)) window.addEventListener(type, heard, { capture: true })
    window.addEventListener('mouseup', this.released)
    this.stop = () => {
      for (const [type, heard] of Object.entries(ahead)) window.removeEventListener(type, heard, { capture: true })
      window.removeEventListener('mouseup', this.released)
      selected.unsubscribe()
    }
  }

  override unmounted(): void {
    this.stop?.()
  }
}
