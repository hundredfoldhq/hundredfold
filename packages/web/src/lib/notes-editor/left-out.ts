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
 */
import { DefaultTool } from '@blocksuite/affine/blocks/surface'
import { ViewExtensionProvider, type ViewExtensionContext } from '@blocksuite/affine/ext-loader'
import { ToolbarModuleExtension } from '@blocksuite/affine/shared/services'
import { BlockFlavourIdentifier } from '@blocksuite/affine/std'
import { BaseTool } from '@blocksuite/affine/std/gfx'
import { InlineMarkdownExtension, InlineSpecExtension } from '@blocksuite/affine/std/inline'
import type { ExtensionType } from '@blocksuite/affine/store'
import { html } from 'lit'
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
 * Toolbar actions that lead to a part left out: a group, a link to another document, a database, or a link
 * turned into a card or an embed, and the choice of canvas face, of which there is one. An override with the
 * same id and `when: false` takes each off.
 */
const OFF_TOOLBARS: Record<string, { id: string; actions?: string[] }[]> = {
  // Selected text and blocks on a page or in a card.
  'affine:note': [{ id: 'd.convert-to-database' }, { id: 'e.convert-to-linked-doc' }],
  'affine:link': [{ id: 'c.conversions' }],
  // Anything selected on the canvas.
  'affine:surface:*': [{ id: 'c.add-group' }, { id: 'd.conversions' }, { id: 'Z.a.selection', actions: ['b.create-group'] }],
  'affine:surface:shape': [{ id: 'a.font' }],
  'affine:surface:connector': [{ id: 'a.font' }],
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

class NoCanvasTextTool extends BaseTool {
  static override toolName = 'text'

  override activate() {
    // After the switch to this tool has finished, not inside it.
    queueMicrotask(() => this.gfx.tool.setTool(DefaultTool))
  }
}

export class LeftOut extends ViewExtensionProvider {
  override name = 'note-left-out'

  override setup(context: ViewExtensionContext) {
    super.setup(context)
    context.register([...standIns, replaceMathsShortcut, ...toolbarsWithoutThem])
    if (this.isEdgeless(context.scope)) context.register(NoCanvasTextTool)
  }
}
