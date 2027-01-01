/**
 * Nothing the editor does reaches another site.
 *
 * A picture named by pasted HTML or Markdown would be fetched at once, through an image proxy the package's
 * authors run and then from its own site. The package keeps that fetch in one replaceable function; the one
 * here reads only a `data:` or `blob:` address, which holds what it names. Any other picture is left out of what
 * was pasted: one on another site, and one that would make the app ask its own server for an address a page chose.
 *
 * The package also sets itself up with that proxy and with a link preview service of the same authors. Neither
 * is used: the proxy's address is emptied, and the preview service is one that knows nothing.
 */
import { FetchUtils, ImageProxyService } from '@blocksuite/affine/shared/adapters'
import { LinkPreviewServiceIdentifier, type LinkPreviewProvider } from '@blocksuite/affine/shared/services'
import { ViewExtensionProvider, type ViewExtensionContext } from '@blocksuite/affine/ext-loader'
import type { Store } from '@blocksuite/affine/store'

const isHere = (url: string): boolean => url.startsWith('data:') || url.startsWith('blob:')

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
