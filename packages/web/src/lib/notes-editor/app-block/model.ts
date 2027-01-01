/** A custom app in a note: which app, where in it, and how large. It holds no code, no address and nothing of the app's. */
import { GfxCompatible, type GfxCommonBlockProps, type GfxElementGeometry } from '@blocksuite/affine/std/gfx'
import { BlockModel, BlockSchemaExtension, defineBlockSchema } from '@blocksuite/affine/store'
import { APP_BLOCK, type AppPart } from '@hundredfold/gateway-events'
import { FIRST } from './size'

export type AppBlockProps = {
  app: string
  /** The path below the app's address, `/` at its first page. */
  path: string
  part: AppPart
  /** On the page: 0 is as wide as the note. On the canvas the size is in `xywh`, which on the page is all zeros. */
  width: number
  height: number
} & Omit<GfxCommonBlockProps, 'scale' | 'rotate'>

const AppBlockSchema = defineBlockSchema({
  flavour: APP_BLOCK,
  props: (): AppBlockProps => ({ app: '', path: '/', part: 'page', width: 0, height: FIRST.height, index: 'a0', xywh: '[0,0,0,0]', lockedBySelf: false }),
  metadata: { version: 1, role: 'content' },
  toModel: () => new AppBlockModel(),
})

export class AppBlockModel extends GfxCompatible<AppBlockProps>(BlockModel) implements GfxElementGeometry {}

export const AppBlockSchemaExtension = BlockSchemaExtension(AppBlockSchema)
