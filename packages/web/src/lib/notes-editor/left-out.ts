/**
 * What has to be done about the parts a note does not have, beyond not registering them: the editor's other
 * parts still name some of them.
 *
 * Its text formatting names maths, links to other documents, footnotes and mentions, and its managers fail
 * without something registered under those names, so each gets a stand-in that matches no text. The `$$`
 * shortcut that would make maths becomes one that never fires.
 *
 * The canvas's `t` shortcut picks a tool for loose text, which is not one of the canvas's things, and picking a
 * tool that is not there throws. A tool of that name goes straight back to the pointer.
 *
 * And its menus offer some of those parts whether or not they are registered: link cards, embedded views of a
 * stored file, loose text, and a choice of canvas face. Each is taken off here, and no group is made by any route.
 */
import { AttachmentEmbedConfigIdentifier } from '@blocksuite/affine/blocks/attachment'
import { DefaultTool, EdgelessCRUDExtension } from '@blocksuite/affine/blocks/surface'
import { ViewExtensionProvider, type ViewExtensionContext } from '@blocksuite/affine/ext-loader'
import { createIdentifierFromConstructor } from '@blocksuite/affine/global/di'
import { ToolbarModuleExtension } from '@blocksuite/affine/shared/services'
import { BlockFlavourIdentifier, StdIdentifier, type BlockStdScope } from '@blocksuite/affine/std'
import { BaseTool } from '@blocksuite/affine/std/gfx'
import { InlineMarkdownExtension, InlineSpecExtension } from '@blocksuite/affine/std/inline'
import type { ExtensionType } from '@blocksuite/affine/store'
import { SlashMenuExtension } from '@blocksuite/affine/widgets/slash-menu'
import { css, html, type CSSResult, type LitElement } from 'lit'
import { z } from 'zod'

const FORMATS = ['latex', 'reference', 'footnote', 'mention']

const standIns = FORMATS.map((name) =>
  InlineSpecExtension({
    name,
    // Accepts what is there, so that other formatting on the same words is kept.
    schema: z.unknown(),
    match: () => false,
    renderer: () => html``,
  }),
)

const silent = { name: 'latex', pattern: /(?!)/, action: () => {} }

const replaceMathsShortcut: ExtensionType = {
  setup: (di) => di.override(InlineMarkdownExtension(silent).identifier, () => silent),
}

/**
 * Toolbar actions that lead to a part left out: a group, a link to another document, a database, a link turned
 * into a card or an embed, a stored file shown embedded, a picture turned into a file card (whose way back is the
 * embedded view), and the choice of canvas face, of which there is one. An override with the same id and
 * `when: false` takes each off.
 */
const OFF_TOOLBARS: Record<string, { id: string; actions?: string[] }[]> = {
  // Selected text and blocks on a page or in a card.
  'affine:note': [{ id: 'd.convert-to-database' }, { id: 'e.convert-to-linked-doc' }],
  'affine:link': [{ id: 'c.conversions' }],
  'affine:image': [{ id: 'b.conversions' }],
  'affine:attachment': [{ id: 'b.conversions' }],
  'affine:surface:attachment': [{ id: 'b.conversions' }],
  // Anything selected on the canvas.
  'affine:surface:*': [{ id: 'c.add-group' }, { id: 'd.conversions' }, { id: 'Z.a.selection', actions: ['b.create-group'] }],
  // A frame shown on the page, which is a part a note does not have.
  'affine:surface:frame': [{ id: 'a.insert-into-page' }],
  'affine:surface:shape': [{ id: 'g.text-a.font' }],
  'affine:surface:connector': [{ id: 'g.text-a.font' }],
}

const off = (id: string) => ({ id, when: false, run: () => {} })

const toolbarsWithoutThem: ExtensionType[] = Object.entries(OFF_TOOLBARS).map(([flavour, actions]) =>
  ToolbarModuleExtension({
    id: BlockFlavourIdentifier(`custom:${flavour}`),
    config: {
      actions: actions.map(({ id, actions }) => (actions ? { id, actions: actions.map(off) } : off(id))),
    },
  }),
)

/**
 * No stored file is shown embedded: each is a card to download, whatever the note says of it. Without this a PDF,
 * a video or a sound could be played from inside the page.
 */
const noEmbeddedFiles: ExtensionType = {
  setup: (di) => {
    for (const name of ['image', 'pdf', 'video', 'audio']) {
      di.override(AttachmentEmbedConfigIdentifier(name), () => ({ name, check: () => false }))
    }
  },
}

/** The slash menu without its `PDF` entry, which is a second way to attach a file, named for its embedded view. */
class NoteSlashMenu extends SlashMenuExtension {
  constructor(std: BlockStdScope) {
    super(std)
    const { items } = this.config
    this.config = { items: (ctx) => (typeof items === 'function' ? items(ctx) : items).filter((item) => item.name !== 'PDF' || !item.group?.startsWith('4_')) }
  }
}

const slashMenuWithoutThem: ExtensionType = {
  setup: (di) => di.override(createIdentifierFromConstructor<SlashMenuExtension>(SlashMenuExtension), NoteSlashMenu, [StdIdentifier]),
}

/**
 * No group is made, whatever asks for one: a key, the lock button on several things, a command. Locking several
 * things then locks each.
 */
class NoGroups extends EdgelessCRUDExtension {
  constructor(std: BlockStdScope) {
    super(std)
    const add = this.addElement
    this.addElement = (type, props) => (type === 'group' ? undefined : add(type, props))
  }
}

const noGroups: ExtensionType = {
  setup: (di) => di.override(createIdentifierFromConstructor<EdgelessCRUDExtension>(EdgelessCRUDExtension), NoGroups, [StdIdentifier]),
}

/**
 * Takes away something an element of the editor draws inside its own shadow root, where no page stylesheet
 * reaches. The element has to be defined, and it counts for elements made from then on.
 */
function hideInside(tag: string, rule: CSSResult) {
  const element = customElements.get(tag) as unknown as typeof LitElement
  element.elementStyles.push(rule)
}

interface Highlighting {
  model: { props: { language$: { value: string | null } } }
  langs: { id: string; name: string; aliases?: string[] }[]
  highlightTokens$: { value: unknown[] }
  _updateHighlightTokens(): void
}

/**
 * A code block whose language is not on the list drops the name from the note as soon as it is shown. Here the name
 * stays, and the code is plain text.
 */
function keepUnknownLanguages() {
  const { prototype } = customElements.get('affine-code') as unknown as { prototype: Highlighting }
  const highlight = prototype._updateHighlightTokens
  prototype._updateHighlightTokens = function (this: Highlighting) {
    const written = this.model.props.language$.value
    const known = written === null || this.langs.some(({ id, name, aliases }) => id === written || name === written || aliases?.includes(written))
    if (known) highlight.call(this)
    else this.highlightTokens$.value = []
  }
}

class NoCanvasTextTool extends BaseTool {
  static override toolName = 'text'

  override activate() {
    // After the switch to this tool has finished, not inside it.
    queueMicrotask(() => this.gfx.tool.setTool(DefaultTool))
  }
}

export class LeftOut extends ViewExtensionProvider {
  override name = 'note-left-out'

  override effect() {
    super.effect()
    keepUnknownLanguages()
    // The card tool's link card: a picture of one on the toolbar's button, and the button that makes one, the
    // second of the menu's first group (picture, link, file).
    hideInside('edgeless-note-senior-button', css`.link { display: none }`)
    hideInside('edgeless-note-menu', css`.button-group-container:first-child edgeless-tool-icon-button:nth-of-type(2) { display: none }`)
    // A shape that belongs to a mind map offers to add to it.
    hideInside('edgeless-auto-complete', css`.edgeless-auto-complete-arrow-wrapper.mindmap { display: none }`)
    // Dragging a shape's arrow out offers to make something at its end. `Text` there, the fourth from the last, is
    // the loose text that is not one of the canvas's things.
    hideInside('edgeless-auto-complete-panel', css`.auto-complete-panel-container edgeless-tool-icon-button:nth-last-of-type(4) { display: none }`)
  }

  override setup(context: ViewExtensionContext) {
    super.setup(context)
    context.register([...standIns, replaceMathsShortcut, ...toolbarsWithoutThem, noEmbeddedFiles, slashMenuWithoutThem, noGroups])
    if (this.isEdgeless(context.scope)) context.register(NoCanvasTextTool)
  }
}
