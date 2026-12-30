/**
 * Nothing the editor does reaches another site.
 *
 * A picture named by pasted HTML or Markdown would be fetched at once, through an image proxy the package's
 * authors run and then from its own site. The package keeps that fetch in one replaceable function; the one
 * here reads only what is already here, and a picture that is elsewhere is left out of what was pasted.
 *
 * The package also sets itself up with that proxy and with a link preview service of the same authors. Neither
 * is used: the proxy's address is emptied, and the preview service is one that knows nothing.
 */
import { FetchUtils, ImageProxyService } from '@blocksuite/affine/shared/adapters'
import { LinkPreviewServiceIdentifier, type LinkPreviewProvider } from '@blocksuite/affine/shared/services'
import { ViewExtensionProvider, type ViewExtensionContext } from '@blocksuite/affine/ext-loader'
import type { Store } from '@blocksuite/affine/store'

const isHere = (url: string): boolean =>
  url.startsWith('data:') || url.startsWith('blob:') || new URL(url, window.location.href).origin === window.location.origin

export function keepFetchesHere(): void {
  FetchUtils.fetchImage = async (url, init) => (isHere(url) ? fetch(url, init) : null)
}

export const forgetImageProxy = (store: Store): void => store.get(ImageProxyService).setImageProxyURL('')

const noPreviews: LinkPreviewProvider = { query: async () => ({}), endpoint: '', setEndpoint: () => {} }

export class NoOutsideServices extends ViewExtensionProvider {
  override name = 'note-no-outside-services'

  override setup(context: ViewExtensionContext) {
    super.setup(context)
    context.register({ setup: (di) => di.override(LinkPreviewServiceIdentifier, () => noPreviews) })
  }
}
