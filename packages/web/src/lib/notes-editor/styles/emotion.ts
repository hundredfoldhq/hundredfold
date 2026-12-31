/**
 * What the editor's packages get when they ask for `@emotion/css`: the same `css`, whose rules are held inside the
 * editor and go on the page and away with the other styles. The package's own would write them into the page for good.
 */
import createEmotion from '@emotion/css/create-instance'
import { addStyle } from './registry'

/** Where emotion writes, which is never part of the page. */
const written = document.createElement('div')
const emotion = createEmotion({ key: 'notes-editor', container: written, speedy: false })

export const css: typeof emotion.css = (...styles: unknown[]) => {
  const name = (emotion.css as (...all: unknown[]) => string)(...styles)
  // A `<style>` for each new rule, and none for styles already seen.
  for (const style of [...written.children]) {
    addStyle(style.textContent ?? '')
    style.remove()
  }
  return name
}
