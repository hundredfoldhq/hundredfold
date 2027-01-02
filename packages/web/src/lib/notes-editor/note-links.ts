/**
 * Links to other notes, in the editor. A link with no words of its own is drawn as one thing, with its note's icon and
 * title; `[[` and the `/` menu put one in. The editor knows no note: the screen says what each link is and what may be
 * linked to (`lib/note-link.ts`).
 */
import { StoreExtensionProvider, ViewExtensionProvider, type StoreExtensionContext, type ViewExtensionContext } from '@blocksuite/affine/ext-loader'
import { createIdentifier } from '@blocksuite/affine/global/di'
import { LinkInlineSpecExtension } from '@blocksuite/affine/inlines/link'
import { InlineDeltaToHtmlAdapterExtension } from '@blocksuite/affine/shared/adapters'
import { isFuzzyMatch } from '@blocksuite/affine/shared/utils'
import { LifeCycleWatcher, ShadowlessElement, StdIdentifier, TextSelection, type BlockStdScope } from '@blocksuite/affine/std'
import { INLINE_ROOT_ATTR, InlineSpecExtension, ZERO_WIDTH_FOR_EMBED_NODE, type InlineEditor, type InlineRootElement } from '@blocksuite/affine/std/inline'
import type { ExtensionType, TransformerMiddleware } from '@blocksuite/affine/store'
import type { LinkedMenuGroup } from '@blocksuite/affine/widgets/linked-doc'
import type { LinkedDocViewExtensionOptions } from '@blocksuite/affine/widgets/linked-doc/view'
import { SlashMenuConfigExtension, type SlashMenuActionItem } from '@blocksuite/affine/widgets/slash-menu'
import { html, svg } from 'lit'
import { z } from 'zod'
import { bareRuns, dragAddress, isBareLink, joinedSpaces, LINK_CLASSES, noteLinkAddress, noteLinkAt, wantsBeside, wholeAddress, type IconPaths, type LinkLook, type NoteChoice, type NoteLinks, type PastedLink, type Run } from '@/lib/note-link'

export const NoteLinksIdentifier = createIdentifier<NoteLinks>('NoteLinks')

const drawn = ({ layer, line }: IconPaths, className: string) =>
  html`<svg class=${className} viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">${layer ? svg`<path d=${layer} opacity="0.2"></path>` : ''}<path d=${line}></path></svg>`

/** Where no screen says what a link is. */
const UNKNOWN: LinkLook = { words: 'Note', label: 'Link to a note', muted: true, icon: { line: '' } }

class NoteLinkChip extends ShadowlessElement {
  static override properties = { address: { attribute: false }, selected: { type: Boolean }, std: { attribute: false } }

  declare address: string
  declare selected: boolean
  declare std: BlockStdScope

  private stop: (() => void) | undefined

  private get links(): NoteLinks | null {
    return this.std.getOptional(NoteLinksIdentifier)
  }

  override connectedCallback() {
    super.connectedCallback()
    this.stop = this.links?.subscribe(() => this.requestUpdate())
  }

  override disconnectedCallback() {
    this.stop?.()
    super.disconnectedCallback()
  }

  private readonly drag = (event: DragEvent) => {
    event.stopPropagation()
    dragAddress(event.dataTransfer, this.address)
  }

  private readonly press = (event: MouseEvent) => {
    const target = noteLinkAt(this.address)
    if (!target || event.button > 1) return
    event.preventDefault()
    this.links?.open(target, wantsBeside(event))
  }

  override render() {
    const { id } = noteLinkAt(this.address) ?? { id: '' }
    const look = this.links?.look(id) ?? UNKNOWN
    // The zero-width piece at the end is what lets the caret count this as the one character it is.
    return html`<span class="${LINK_CLASSES.link} ${look.muted ? LINK_CLASSES.muted : ''}" role="link" aria-label=${look.label} data-note-link=${id} data-selected=${this.selected} draggable="true" @dragstart=${this.drag} @click=${this.press} @auxclick=${this.press}>${drawn(look.icon, LINK_CLASSES.icon)}<span class=${LINK_CLASSES.words}>${look.words}</span><v-text .str=${ZERO_WIDTH_FOR_EMBED_NODE}></v-text></span>`
  }
}

const isBare = (delta: { insert: string; attributes?: { link?: string | null } }) => isBareLink(delta.insert, delta.attributes?.link)

/**
 * The address of the link drawn as a single thing at this place in a line of text. A space among a link's words is none.
 */
function chipAt(editor: InlineEditor, index: number): string | undefined {
  const runs: Array<Run & { insert: string }> = editor.yTextDeltas
  let end = 0
  const at = index < 0 ? -1 : runs.findIndex(({ insert }) => index < (end += insert.length))
  return at >= 0 && bareRuns(runs)[at] ? (runs[at]!.attributes as { link: string }).link : undefined
}

const wordsLink = (std: BlockStdScope, delta: { insert: string }) => html`<affine-link .std=${std} .delta=${delta}></affine-link>`

/** Under the name the editor's text formatting has for links to its own documents, which a note does not have. */
const chip = InlineSpecExtension('reference', (provider) => ({
  name: 'reference',
  // Accepts what is there, so that other formatting on the same character is kept.
  schema: z.unknown(),
  match: isBare,
  renderer: ({ delta, selected, editor, startOffset }) =>
    chipAt(editor, startOffset) === undefined
      ? wordsLink(provider.get(StdIdentifier), delta)
      : html`<note-link-chip .std=${provider.get(StdIdentifier)} .address=${delta.attributes!.link!} .selected=${!!selected}></note-link-chip>`,
  embed: true,
}))

/** The editor's own links are those with words. */
const linksWithWords: ExtensionType = {
  setup: (di) =>
    di.override(LinkInlineSpecExtension.identifier, (provider) => ({
      name: 'link',
      schema: z.string().optional().nullable().catch(undefined),
      match: (delta: { insert: string; attributes?: { link?: string | null } }) => !!delta.attributes?.link && !isBare(delta),
      renderer: ({ delta }: { delta: { insert: string } }) => wordsLink(provider.get(StdIdentifier), delta),
    })),
}

/** Puts a link to a note where the caret is, or in place of what is selected, and the caret after it. */
export async function putNoteLink(editor: InlineEditor, address: string, range = editor.getInlineRange()): Promise<void> {
  if (!range) return
  editor.insertText(range, ' ', { link: address })
  await editor.waitForUpdate()
  editor.setInlineRange({ index: range.index + 1, length: 0 })
}

/** The notes to offer in a note's editor: all but the note itself. */
function offered(std: BlockStdScope): NoteChoice[] {
  const here = std.host.closest('[data-note-tab]')?.getAttribute('data-note-tab')
  return (std.getOptional(NoteLinksIdentifier)?.choices() ?? []).filter(({ id }) => id !== here)
}

const GROUP = 'Link to note'
const SHOWN_AT_FIRST = 8

type Picker = HTMLElement & { context: { inlineEditor: InlineEditor; close(): void } }

/** Closes what `[[` opened where no note matches, and leaves what was typed. */
function closePicker(editor: InlineEditor): void {
  queueMicrotask(() => {
    for (const picker of document.querySelectorAll<Picker>('affine-linked-doc-popover')) {
      if (picker.context.inlineEditor === editor) picker.context.close()
    }
  })
}

/** What `[[` offers, narrowed by what is typed after it. */
export function notesToLink(query: string, abort: () => void, std: BlockStdScope, editor: InlineEditor): LinkedMenuGroup[] {
  const notes = offered(std).filter(({ title }) => isFuzzyMatch(title, query))
  if (!notes.length) {
    closePicker(editor)
    return []
  }
  return [{
    name: GROUP,
    maxDisplay: SHOWN_AT_FIRST,
    overflowText: `${notes.length - SHOWN_AT_FIRST} more notes`,
    items: notes.map(({ id, title, icon }) => ({
      key: id,
      name: title,
      icon: drawn(icon, 'size-5'),
      action: () => {
        // Takes away the brackets and what was typed after them.
        abort()
        void putNoteLink(editor, noteLinkAddress({ id }))
      },
    })),
  }]
}

/** `[[`, and the same typed with a keyboard set for Chinese or Japanese, offers notes and nothing else. */
export const linkPicker: LinkedDocViewExtensionOptions = {
  triggerKeys: ['[[', '【【'],
  getMenus: (query, abort, host, editor) => notesToLink(query, abort, host.std, editor),
}

const inlineEditorOf = (std: BlockStdScope, block: string): InlineEditor | undefined =>
  std.view.getBlock(block)?.querySelector<InlineRootElement>(`[${INLINE_ROOT_ATTR}]`)?.inlineEditor

/** The menu finds an entry on the screen by a selector with its name in double quotes. */
const plain = (name: string) => name.replace(/"/g, "'").replace(/\\/g, '/')

/**
 * The newest of the same notes in the `/` menu, after everything else there; `[[` finds any of them. Two with one title
 * are told apart by their number.
 */
function slashItems(std: BlockStdScope): SlashMenuActionItem[] {
  const seen = new Map<string, number>()
  return offered(std).slice(0, SHOWN_AT_FIRST).map(({ id, title, icon }, at) => {
    const times = (seen.get(title) ?? 0) + 1
    seen.set(title, times)
    return {
      name: plain(times > 1 ? `${title} (${times})` : title),
      description: 'Link to this note.',
      icon: drawn(icon, 'block size-[18px]'),
      group: `6_${GROUP}@${at}`,
      searchAlias: ['link', 'note'],
      action: ({ std, model }) => {
        const editor = inlineEditorOf(std, model.id)
        if (editor) void putNoteLink(editor, noteLinkAddress({ id }))
      },
    }
  })
}

const slashMenu = SlashMenuConfigExtension('note-links', { items: ({ std }) => slashItems(std) })

/** The text the caret or the selection is in: a line's, or a table cell's. */
function textAtSelection(std: BlockStdScope): InlineEditor | undefined {
  const anchor = window.getSelection()?.anchorNode
  const element = anchor instanceof Element ? anchor : anchor?.parentElement
  const at = element?.closest<InlineRootElement>(`[${INLINE_ROOT_ATTR}]`)?.inlineEditor
  if (at) return at
  const text = std.selection.find(TextSelection)
  return text ? inlineEditorOf(std, text.from.blockId) : undefined
}

/** A copy as HTML gives a link without words by its address, and never by the title it was read by. */
const asHtml = InlineDeltaToHtmlAdapterExtension({
  name: 'note-link',
  match: isBare,
  toAST: (delta) => {
    const href = wholeAddress(delta.attributes!.link!)
    return { type: 'element', tagName: 'a', properties: { href }, children: [{ type: 'text', value: href }] }
  },
})

/** The same for a copy as plain text, which takes a line's characters and nothing of how they are formatted. */
export function addressesForWords<Value>(value: Value): Value {
  if (Array.isArray(value)) return value.map(addressesForWords) as Value
  if (!value || typeof value !== 'object') return value
  const { insert, attributes } = value as { insert?: unknown; attributes?: { link?: string } }
  if (typeof insert === 'string' && isBare({ insert, attributes })) return { insert: wholeAddress(attributes!.link!) } as Value
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, addressesForWords(inner)])) as Value
}

/** Joins the spaces among a link's words to them, in a snapshot and everything under it. */
function joinRuns(value: unknown): void {
  if (!value || typeof value !== 'object') return
  const text = value as { delta?: Run[] }
  if (Array.isArray(text.delta)) text.delta = joinedSpaces(text.delta)
  else Object.values(value).forEach(joinRuns)
}

/** What a copy is made from, before anything reads it: there a space among a link's words is not taken for a link. */
export const wholeLinkWords: TransformerMiddleware = ({ slots }) => {
  const exported = slots.afterExport.subscribe(({ snapshot }) => joinRuns(snapshot))
  return () => exported.unsubscribe()
}

export class NoteLinkStoreExtension extends StoreExtensionProvider {
  override name = 'note-links'

  override setup(context: StoreExtensionContext) {
    super.setup(context)
    context.register(asHtml)
  }
}

const isCode = (element: Element) => element.closest('affine-code') !== null

/** The text a paste goes into, where it is one that takes a link: not code, and not a selection over several lines. */
function textForPaste(std: BlockStdScope): InlineEditor | undefined {
  const anchor = window.getSelection()?.anchorNode
  const element = anchor instanceof Element ? anchor : anchor?.parentElement
  if (!element || !std.host.contains(element) || isCode(element) || std.selection.find(TextSelection)?.to) return
  return element.closest<InlineRootElement>(`[${INLINE_ROOT_ATTR}]`)?.inlineEditor
}

/** What the paste is of one of the app's notes, by its address alone. Blocks copied in the editor are themselves. */
export function pastedNote(std: BlockStdScope, data: DataTransfer | null): PastedLink | undefined {
  if (!data || data.files.length > 0 || data.getData('text/html').includes('data-blocksuite-snapshot')) return
  return std.getOptional(NoteLinksIdentifier)?.pasted(data.getData('text/plain').trim()) ?? undefined
}

/** The caret in this text: as the editor has recorded it, or as the browser has it where a new line is not recorded yet. */
function caretIn(editor: InlineEditor) {
  const selection = window.getSelection()
  return editor.getInlineRange() ?? (selection?.rangeCount ? editor.toInlineRange(selection.getRangeAt(0)) : null)
}

/** Pasted into words, the address is a link: to the words selected, or else one of its own. False where no text takes it. */
export function pasteNoteIntoText(std: BlockStdScope, { address, words }: PastedLink): boolean {
  const editor = textForPaste(std)
  const range = editor && caretIn(editor)
  if (!editor || !range) return false
  std.store.captureSync()
  if (range.length > 0) editor.formatText(range, { link: address })
  else if (words === undefined) void putNoteLink(editor, address, range)
  else {
    editor.insertText(range, words, { link: address })
    editor.setInlineRange({ index: range.index + words.length, length: 0 })
  }
  return true
}

/** Whether the selection was made from its end towards its start. */
function backwards({ anchorNode, anchorOffset, focusNode, focusOffset }: Selection): boolean {
  if (!anchorNode || !focusNode || (anchorNode === focusNode && anchorOffset === focusOffset)) return false
  const onwards = document.createRange()
  onwards.setStart(anchorNode, anchorOffset)
  onwards.setEnd(focusNode, focusOffset)
  return onwards.collapsed
}

/**
 * The selection's place in one line of text: the end that stays and the end that moves. Read from the browser as it is
 * now, since a key held down is ahead of what the editor has recorded.
 */
function endsOf(editor: InlineEditor, selection: Selection): readonly [number, number] | undefined {
  const { anchorNode, focusNode } = selection
  if (!editor.rootElement?.contains(anchorNode) || !editor.rootElement.contains(focusNode)) return
  const range = editor.toInlineRange(selection.getRangeAt(0))
  if (!range) return
  const end = range.index + range.length
  return backwards(selection) ? [end, range.index] : [range.index, end]
}

/** The address of the link the selection is on, where it is on one and nothing else. */
function chosenLink(std: BlockStdScope): string | undefined {
  const editor = textAtSelection(std)
  const selection = document.getSelection()
  const ends = editor && selection ? endsOf(editor, selection) : undefined
  if (!editor || !ends || Math.abs(ends[1] - ends[0]) !== 1) return
  return chipAt(editor, Math.min(...ends))
}

/** Cmd or Ctrl and Enter opens the link the selection is on. */
function opensChosen(std: BlockStdScope, event: KeyboardEvent): boolean {
  if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return false
  const target = noteLinkAt(chosenLink(std))
  const links = std.getOptional(NoteLinksIdentifier)
  if (!target || !links) return false
  links.open(target, false)
  return true
}

/** The browser's place for one place in a line of text. Each end of a selection is asked for by itself. */
function placeAt(editor: InlineEditor, index: number): readonly [Node, number] | undefined {
  const range = editor.toDomRange({ index, length: 0 })
  return range ? [range.endContainer, range.endOffset] : undefined
}

/** Sets the selection from one place in a line of text to another, keeping which end moves. */
function selectText(editor: InlineEditor, selection: Selection, from: number, to: number): boolean {
  const [anchor, focus] = [placeAt(editor, from), placeAt(editor, to)]
  if (!anchor || !focus) return false
  selection.setBaseAndExtent(anchor[0], anchor[1], focus[0], focus[1])
  return true
}

/** Which way Shift with Left or Right steps, on its own: by words and lines is the editor's. */
function oneStep(event: KeyboardEvent): number {
  if (!event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return 0
  if (event.key === 'ArrowLeft') return -1
  return event.key === 'ArrowRight' ? 1 : 0
}

/** Where one step from a place lands: past the whole character there, as a reader counts characters. */
function stepped(text: string, from: number, step: number): number {
  const character = new Intl.Segmenter().segment(text).containing(step > 0 ? from : from - 1)
  if (!character) return from + step
  return step > 0 ? character.index + character.segment.length : character.index
}

/**
 * Shift with Left or Right beside a link takes the link in, or lets it out, as one character: the selection is moved by
 * its place in the text.
 */
function extendsByOne(std: BlockStdScope, event: KeyboardEvent): boolean {
  const step = oneStep(event)
  const editor = step ? textAtSelection(std) : undefined
  const selection = document.getSelection()
  const ends = editor && selection ? endsOf(editor, selection) : undefined
  if (!editor || !selection || !ends) return false
  const [staying, moving] = ends
  const next = stepped(editor.yTextString, moving, step)
  if (next < 0 || next > editor.yTextLength || ![moving - 1, moving].some((index) => chipAt(editor, index))) return false
  return selectText(editor, selection, staying, next)
}

/** The keys a link drawn as one thing needs, heard before the editor's own. */
class NoteLinkKeys extends LifeCycleWatcher {
  static override readonly key = 'note-link-keys'

  private stop: (() => void) | undefined

  override mounted(): void {
    const host = this.std.host
    const heard = (event: KeyboardEvent) => {
      if (!opensChosen(this.std, event) && !extendsByOne(this.std, event)) return
      event.preventDefault()
      event.stopPropagation()
    }
    host.addEventListener('keydown', heard, true)
    this.stop = () => host.removeEventListener('keydown', heard, true)
  }

  override unmounted(): void {
    this.stop?.()
  }
}

export class NoteLinkViewExtension extends ViewExtensionProvider {
  override name = 'note-links'

  override effect() {
    super.effect()
    if (!customElements.get('note-link-chip')) customElements.define('note-link-chip', NoteLinkChip)
  }

  override setup(context: ViewExtensionContext) {
    super.setup(context)
    context.register([chip, linksWithWords, slashMenu, NoteLinkKeys])
  }
}
