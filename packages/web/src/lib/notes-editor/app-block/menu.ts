/** The apps there are, as a group of the `/` menu: after what else goes in a note, and before dates and actions. */
import { SlashMenuConfigExtension, type SlashMenuActionItem } from '@blocksuite/affine/widgets/slash-menu'
import { html } from 'lit'
import { NoteAppsIdentifier, type NoteAppChoice } from './apps'
import { goToApp, putAppOnPage } from './insert'

/** The menu is drawn apart from the page's styles, so the picture takes its size with it. */
function pictureOf(icon: Element | null): Node | undefined {
  const copy = icon?.cloneNode(true) as HTMLElement | SVGElement | undefined
  if (copy) Object.assign(copy.style, { display: 'block', width: '18px', height: '18px' })
  return copy
}

/** The menu finds an entry on the screen by a selector with its name in double quotes. */
const plain = (name: string) => name.replace(/"/g, "'").replace(/\\/g, '/')

const entry = ({ name, place, icon }: NoteAppChoice, at: number): SlashMenuActionItem => ({
  name: plain(name),
  description: 'Put this app in the note.',
  icon: html`${pictureOf(icon)}`,
  group: `5_Your apps@${at}`,
  searchAlias: [place.app, 'app'],
  action: ({ std, model }) => {
    // A line with nothing on it makes way, as for a picture.
    const made = putAppOnPage(std, place, model, model.flavour === 'affine:paragraph' && !model.text?.length && !model.children.length ? 'instead' : 'after')
    if (made) void goToApp(std, made)
  },
})

export const appsInMenu = SlashMenuConfigExtension('note-apps', {
  items: ({ std }) => (std.getOptional(NoteAppsIdentifier)?.list() ?? []).map(entry),
})
