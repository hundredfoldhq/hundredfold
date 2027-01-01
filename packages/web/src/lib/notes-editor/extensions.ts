/**
 * The blocks a note can hold: text, headings, lists, tasks, quotes, code, dividers, tables, pictures, files, cards,
 * shapes, connectors, frames, pen and custom apps. Databases, mind maps, templates and every embed that calls another site are
 * left out by not being named here.
 */
// Two canvas widgets the umbrella package does not re-export come from their own packages, at the same version.
import { EdgelessSelectedRectViewExtension } from '@blocksuite/affine-widget-edgeless-selected-rect/view'
import { EdgelessZoomToolbarViewExtension } from '@blocksuite/affine-widget-edgeless-zoom-toolbar/view'
import { AttachmentStoreExtension } from '@blocksuite/affine/blocks/attachment/store'
import { AttachmentViewExtension } from '@blocksuite/affine/blocks/attachment/view'
import { CodeStoreExtension } from '@blocksuite/affine/blocks/code/store'
import { CodeBlockViewExtension } from '@blocksuite/affine/blocks/code/view'
import { DividerStoreExtension } from '@blocksuite/affine/blocks/divider/store'
import { DividerViewExtension } from '@blocksuite/affine/blocks/divider/view'
import { FrameStoreExtension } from '@blocksuite/affine/blocks/frame/store'
import { FrameViewExtension } from '@blocksuite/affine/blocks/frame/view'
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
import { BrushViewExtension } from '@blocksuite/affine/gfx/brush/view'
import { ConnectorStoreExtension } from '@blocksuite/affine/gfx/connector/store'
import { ConnectorViewExtension } from '@blocksuite/affine/gfx/connector/view'
import { NoteViewExtension as GfxNoteViewExtension } from '@blocksuite/affine/gfx/note/view'
import { PointerViewExtension } from '@blocksuite/affine/gfx/pointer/view'
import { ShapeStoreExtension } from '@blocksuite/affine/gfx/shape/store'
import { ShapeViewExtension } from '@blocksuite/affine/gfx/shape/view'
import { LinkStoreExtension } from '@blocksuite/affine/inlines/link/store'
import { LinkViewExtension } from '@blocksuite/affine/inlines/link/view'
import { InlinePresetStoreExtension } from '@blocksuite/affine/inlines/preset/store'
import { InlinePresetViewExtension } from '@blocksuite/affine/inlines/preset/view'
import { DragHandleViewExtension } from '@blocksuite/affine/widgets/drag-handle/view'
import { EdgelessDraggingAreaViewExtension } from '@blocksuite/affine/widgets/edgeless-dragging-area/view'
import { EdgelessToolbarViewExtension } from '@blocksuite/affine/widgets/edgeless-toolbar/view'
import { FrameTitleViewExtension } from '@blocksuite/affine/widgets/frame-title/view'
import { PageDraggingAreaViewExtension } from '@blocksuite/affine/widgets/page-dragging-area/view'
import { RemoteSelectionViewExtension } from '@blocksuite/affine/widgets/remote-selection/view'
import { ScrollAnchoringViewExtension } from '@blocksuite/affine/widgets/scroll-anchoring/view'
import { SlashMenuViewExtension } from '@blocksuite/affine/widgets/slash-menu/view'
import { ToolbarViewExtension } from '@blocksuite/affine/widgets/toolbar/view'
import { ViewportOverlayViewExtension } from '@blocksuite/affine/widgets/viewport-overlay/view'
import interLatin from '@/fonts/inter-latin-var.woff2?url'
import { AppStoreExtension, AppViewExtension } from './app-block'
import { LeftOut } from './left-out'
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
]).get('store')

export const viewExtensions = new ViewExtensionManager([
  FoundationViewExtension,
  PointerViewExtension,
  GfxNoteViewExtension,
  BrushViewExtension,
  ShapeViewExtension,
  ConnectorViewExtension,
  AttachmentViewExtension,
  CodeBlockViewExtension,
  DividerViewExtension,
  FrameViewExtension,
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
  NoOutsideServices,
  // The order of the widgets is the order they stack in.
  DragHandleViewExtension,
  FrameTitleViewExtension,
  RemoteSelectionViewExtension,
  ScrollAnchoringViewExtension,
  SlashMenuViewExtension,
  ToolbarViewExtension,
  ViewportOverlayViewExtension,
  EdgelessZoomToolbarViewExtension,
  PageDraggingAreaViewExtension,
  EdgelessSelectedRectViewExtension,
  EdgelessDraggingAreaViewExtension,
  EdgelessToolbarViewExtension,
  // Last: it replaces things the ones above register.
  LeftOut,
])

// Text on the canvas is drawn by script and names a face such as `blocksuite:surface:Inter`. The package would fetch
// its faces from its authors' servers and another font host. Instead every name it can ask for is the app's own
// face, so nothing is fetched and no text falls back to the browser's default.
viewExtensions.configure(FoundationViewExtension, {
  fontConfig: Object.values(FontFamily).flatMap((font) =>
    ['300', '400', '600'].map((weight) => ({ font, url: interLatin, weight, style: 'normal' })),
  ),
})
