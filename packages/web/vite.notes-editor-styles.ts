/**
 * The build's half of holding the notes editor's styles inside the editor (`src/lib/notes-editor/styles`). The
 * other half is in `notes-editor-patches`: the components' own `static styles` are taken in the browser.
 *
 * - The editor's style files are held here and become text, so that no `<link>` stays behind when an editor closes.
 * - A `<style>` in a component's template is handed to the holder, since what is in it is only known on render.
 * - `@emotion/css`, which writes into the page on its own, is swapped for one that goes through the holder.
 */
import path from 'node:path'
import type { Plugin } from 'vite'
import { holdCss } from './src/lib/notes-editor/styles/hold'

const styles = path.resolve(__dirname, 'src/lib/notes-editor/styles')
const registry = JSON.stringify(path.join(styles, 'registry.ts').replace(/\\/g, '/'))

/** Our own style file, and those the packages' `.css.ts` files are compiled to. */
const STYLE_FILE = /\/(src\/lib\/notes-editor\/editor\.css|node_modules\/@blocksuite\/[^?]*\.vanilla\.css)(\?|$)/
const PACKAGE_STYLE_MODULE = /\/node_modules\/@blocksuite\/[^?]*\.css\.ts(\?|$)/
const PACKAGE_SOURCE = /\/node_modules\/@blocksuite\/[^?]*(?<!\.css)\.ts(\?|$)/
/*
 * Every file of the packages with a `<style>` of its own is in one of the two lists, by where that style lands. A new
 * one fails the build until someone has looked.
 */

/** Rendered into the page, so their styles are held. The spinner is rendered into shadow roots as well. */
const ON_THE_PAGE = [
  'affine-block-image/src/components/image-selected-rect.ts',
  'affine-block-paragraph/src/paragraph-block.ts',
  'affine-components/src/icons/loading.ts',
  'affine-gfx-shape/src/text/edgeless-shape-text-editor.ts',
]

/** Held already, by a shadow root or, for the last, by being written into a document of its own to print from. */
const HELD_ELSEWHERE = [
  'affine-block-attachment/src/components/rename-model.ts',
  'affine-block-frame/src/edgeless-toolbar/presentation-toolbar.ts',
  'affine-block-frame/src/present/frame-order-button.ts',
  'affine-block-frame/src/present/navigator-bg-widget.ts',
  'affine-components/src/toolbar/icon-button.ts',
  'affine-components/src/toolbar/tooltip.ts',
  'affine-gfx-note/src/components/note-shadow-panel.ts',
  'affine-widget-edgeless-selected-rect/src/edgeless-selected-rect.ts',
  'affine-widget-edgeless-toolbar/src/button/tool-icon-button.ts',
  'affine-widget-page-dragging-area/src/index.ts',
  'affine-shared/src/utils/print-to-pdf.ts',
]

/** Holds what each `<style>` of a template says, by wrapping it in a call. Undefined where there is nothing to do. */
export function holdTemplateStyles(code: string, file: string): string | undefined {
  if (!code.includes('<style')) return
  const name = file.split('?')[0].split('/node_modules/@blocksuite/').pop()!
  if (HELD_ELSEWHERE.includes(name)) return
  if (!ON_THE_PAGE.includes(name)) throw new Error(`A <style> in a file nobody has looked at, so it may land unheld on the page: ${name}`)
  let found = 0
  const out = code.replace(/<style>([\s\S]*?)<\/style>/g, (_, body: string) => {
    found += 1
    return `<style>\${__heldInTemplate(\`${body}\`)}</style>`
  })
  if (found !== code.split('<style').length - 1) throw new Error(`A <style> that cannot be held: ${file}`)
  return `import { heldInTemplate as __heldInTemplate } from ${registry};\n${out}`
}

export function notesEditorStyles(): Plugin[] {
  return [
    {
      name: 'hundredfold-notes-editor-styles',
      enforce: 'pre',
      resolveId(source, importer) {
        if (source === '@emotion/css' && importer?.replace(/\\/g, '/').includes('/node_modules/@blocksuite/')) return path.join(styles, 'emotion.ts')
      },
      transform(code, id) {
        const file = id.replace(/\\/g, '/')
        if (STYLE_FILE.test(file)) return { code: holdCss(code), map: null }
        if (!PACKAGE_SOURCE.test(file)) return
        const held = holdTemplateStyles(code, file)
        return held === undefined ? undefined : { code: held, map: null }
      },
    },
    {
      // Last, over what vanilla-extract made of a `.css.ts` file: an import of its style file, which would leave a
      // stylesheet on the page for good.
      name: 'hundredfold-notes-editor-style-files',
      enforce: 'post',
      transform(code, id) {
        if (!PACKAGE_STYLE_MODULE.test(id.replace(/\\/g, '/'))) return
        let count = 0
        const out = code.replace(/^import\s+(["'])([^"']+\.vanilla\.css)\1;?$/gm, (_, quote: string, source: string) => {
          count += 1
          return `import __css${count} from ${quote}${source}?inline${quote};\nimport { addHeldStyle as __add${count} } from ${registry};\n__add${count}(__css${count});`
        })
        if (count === 0 && code.includes('.vanilla.css')) throw new Error(`A style file is imported in a way not known: ${id}`)
        return count === 0 ? undefined : { code: out, map: null }
      },
    },
  ]
}
