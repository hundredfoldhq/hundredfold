/**
 * The blocks a note can hold: text, headings, lists, tasks, quotes, code, dividers, tables, pictures, files, cards,
 * shapes, connectors, frames, pen and custom apps. Databases, mind maps, templates and every embed that calls another
 * site are left out by not being named here.
 */
// A canvas widget the umbrella package does not re-export comes from its own package, at the same version. The
// canvas's bar of tools and its zoom are the screen's own, so the editor's are not registered.
import { AttachmentStoreExtension } from '@blocksuite/affine/blocks/attachment/store'
import { AttachmentViewExtension } from '@blocksuite/affine/blocks/attachment/view'
import { CodeStoreExtension } from '@blocksuite/affine/blocks/code/store'
import { CodeBlockViewExtension } from '@blocksuite/affine/blocks/code/view'
import { DividerStoreExtension } from '@blocksuite/affine/blocks/divider/store'
import { DividerViewExtension } from '@blocksuite/affine/blocks/divider/view'
import { FrameStoreExtension } from '@blocksuite/affine/blocks/frame/store'
import { ImageStoreExtension } from '@blocksuite/affine/blocks/image/store'
import { ImageViewExtension } from '@blocksuite/affine/blocks/image/view'
import { ListStoreExtension } from '@blocksuite/affine/blocks/list/store'
import { ListViewExtension } from '@blocksuite/affine/blocks/list/view'
import { NoteStoreExtension } from '@blocksuite/affine/blocks/note/store'
import { NoteViewExtension } from '@blocksuite/affine/blocks/note/view'
import { ParagraphStoreExtension } from '@blocksuite/affine/blocks/paragraph/store'
import { ParagraphViewExtension } from '@blocksuite/affine/blocks/paragraph/view'
import { RootStoreExtension } from '@blocksuite/affine/blocks/root/store'
import { RootViewExtension } from '@blocksuite/affine/blocks/root/view'
import { SurfaceStoreExtension } from '@blocksuite/affine/blocks/surface/store'
import { SurfaceViewExtension } from '@blocksuite/affine/blocks/surface/view'
import { TableStoreExtension } from '@blocksuite/affine/blocks/table/store'
import { TableViewExtension } from '@blocksuite/affine/blocks/table/view'
import { StoreExtensionManager, ViewExtensionManager } from '@blocksuite/affine/ext-loader'
import { FoundationStoreExtension } from '@blocksuite/affine/foundation/store'
import { FoundationViewExtension } from '@blocksuite/affine/foundation/view'
import { FontFamily } from '@blocksuite/affine/model'
import { BrushStoreExtension } from '@blocksuite/affine/gfx/brush/store'
import { ConnectorStoreExtension } from '@blocksuite/affine/gfx/connector/store'
import { ShapeStoreExtension } from '@blocksuite/affine/gfx/shape/store'
import { LinkStoreExtension } from '@blocksuite/affine/inlines/link/store'
import { LinkViewExtension } from '@blocksuite/affine/inlines/link/view'
import { LinkedDocViewExtension } from '@blocksuite/affine/widgets/linked-doc/view'
import { InlinePresetStoreExtension } from '@blocksuite/affine/inlines/preset/store'
import { InlinePresetViewExtension } from '@blocksuite/affine/inlines/preset/view'
import { DragHandleViewExtension } from '@blocksuite/affine/widgets/drag-handle/view'
import { PageDraggingAreaViewExtension } from '@blocksuite/affine/widgets/page-dragging-area/view'
import { RemoteSelectionViewExtension } from '@blocksuite/affine/widgets/remote-selection/view'
import { ScrollAnchoringViewExtension } from '@blocksuite/affine/widgets/scroll-anchoring/view'
import { SlashMenuViewExtension } from '@blocksuite/affine/widgets/slash-menu/view'
import { ToolbarViewExtension } from '@blocksuite/affine/widgets/toolbar/view'
import { ViewportOverlayViewExtension } from '@blocksuite/affine/widgets/viewport-overlay/view'
import interLatin from '@/fonts/inter-latin-var.woff2?url'
import { AppStoreExtension, AppViewExtension } from './app-block'
import { LeftOut } from './left-out'
import { linkPicker, NoteLinkStoreExtension, NoteLinkViewExtension } from './note-links'
import { keepFetchesHere, NoOutsideServices } from './outside'

keepFetchesHere()

export const storeExtensions = new StoreExtensionManager([
  FoundationStoreExtension,
  AttachmentStoreExtension,
  CodeStoreExtension,
  DividerStoreExtension,
  FrameStoreExtension,
  ImageStoreExtension,
  ListStoreExtension,
  NoteStoreExtension,
  ParagraphStoreExtension,
  TableStoreExtension,
  SurfaceStoreExtension,
  RootStoreExtension,
  LinkStoreExtension,
  InlinePresetStoreExtension,
  BrushStoreExtension,
  ShapeStoreExtension,
  ConnectorStoreExtension,
  AppStoreExtension,
  // After the link's and the text formats' own, whose copy as HTML it replaces for a link without words.
  NoteLinkStoreExtension,
]).get('store')

type Providers = ConstructorParameters<typeof ViewExtensionManager>[0]

/** What only the canvas draws with, fetched when a note is first shown as one (`canvas-parts.ts`). */
export interface CanvasViews {
  /** The pointer and what is drawn with it, ahead of the blocks. */
  tools: Providers
  frame: Providers
  /** The widgets, in the order they stack in: the frames' titles low down, what is selected on top. */
  titles: Providers
  overlays: Providers
  /** What is taken out of what the above define. */
  leftOut: Providers
}

const PAGE_ALONE: CanvasViews = { tools: [], frame: [], titles: [], overlays: [], leftOut: [] }

export function viewsFor(canvas: CanvasViews = PAGE_ALONE): ViewExtensionManager {
  const views = new ViewExtensionManager([
    FoundationViewExtension,
    ...canvas.tools,
    AttachmentViewExtension,
    CodeBlockViewExtension,
    DividerViewExtension,
    ...canvas.frame,
    ImageViewExtension,
    ListViewExtension,
    NoteViewExtension,
    ParagraphViewExtension,
    TableViewExtension,
    SurfaceViewExtension,
    RootViewExtension,
    LinkViewExtension,
    InlinePresetViewExtension,
    AppViewExtension,
    NoteLinkViewExtension,
    NoOutsideServices,
    // The order of the widgets is the order they stack in.
    DragHandleViewExtension,
    ...canvas.titles,
    RemoteSelectionViewExtension,
    ScrollAnchoringViewExtension,
    SlashMenuViewExtension,
    LinkedDocViewExtension,
    ToolbarViewExtension,
    ViewportOverlayViewExtension,
    PageDraggingAreaViewExtension,
    ...canvas.overlays,
    // Last: it replaces things the ones above register.
    LeftOut,
    ...canvas.leftOut,
  ])
  // Text on the canvas is drawn by script and names a face such as `blocksuite:surface:Inter`. The package would fetch
  // its faces from its authors' servers and another font host. Instead every name it can ask for is the app's own
  // face, so nothing is fetched and no text falls back to the browser's default.
  views.configure(FoundationViewExtension, {
    fontConfig: Object.values(FontFamily).flatMap((font) =>
      ['300', '400', '600'].map((weight) => ({ font, url: interLatin, weight, style: 'normal' })),
    ),
  })
  views.configure(LinkedDocViewExtension, linkPicker)
  return views
}
