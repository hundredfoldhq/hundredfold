import { StoreExtensionProvider, ViewExtensionProvider, type StoreExtensionContext, type ViewExtensionContext } from '@blocksuite/affine/ext-loader'
import { BlockViewExtension, FlavourExtension } from '@blocksuite/affine/std'
import { APP_BLOCK } from '@hundredfold/gateway-events'
import { literal } from 'lit/static-html.js'
import { AppBlockComponent } from './block'
import { AppKeys } from './keys'
import { appsInMenu } from './menu'
import { AppBlockSchemaExtension } from './model'
import { appAsHtml, appAsText } from './text'

export class AppStoreExtension extends StoreExtensionProvider {
  override name = 'note-app-block'

  override setup(context: StoreExtensionContext) {
    super.setup(context)
    context.register([AppBlockSchemaExtension, appAsHtml])
  }
}

export class AppViewExtension extends ViewExtensionProvider {
  override name = 'note-app-block'

  override effect() {
    super.effect()
    if (!customElements.get('note-app')) customElements.define('note-app', AppBlockComponent)
  }

  override setup(context: ViewExtensionContext) {
    super.setup(context)
    context.register([FlavourExtension(APP_BLOCK), BlockViewExtension(APP_BLOCK, literal`note-app`), AppKeys, appAsText, appsInMenu])
  }
}
