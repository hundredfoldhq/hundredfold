/**
 * Nothing the editor does reaches another site. A picture named by pasted HTML or Markdown would be fetched at
 * once, through an image proxy the package's authors run and then from its own site. The package keeps that
 * fetch in one replaceable function; this one reads only what is already here. A picture that is elsewhere is
 * left out of what was pasted.
 */
import { FetchUtils } from '@blocksuite/affine/shared/adapters'

const isHere = (url: string): boolean =>
  url.startsWith('data:') || url.startsWith('blob:') || new URL(url, window.location.href).origin === window.location.origin

export function keepFetchesHere(): void {
  FetchUtils.fetchImage = async (url, init) => (isHere(url) ? fetch(url, init) : null)
}
