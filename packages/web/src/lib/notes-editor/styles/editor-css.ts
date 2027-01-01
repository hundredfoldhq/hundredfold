/**
 * The editor's own style file, which the build has held. Imported before anything of the packages', so that their
 * styles come after it on the page, as they did when it was a `<link>`.
 */
import css from '../editor.css?inline'
import { addHeldStyle } from './registry'

addHeldStyle(css)
