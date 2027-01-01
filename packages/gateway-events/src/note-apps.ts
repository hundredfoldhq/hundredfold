/**
 * A custom app in a person's note (specs/025-notes-canvas, plan.md P12): the block that holds one, what a plain app, path,
 * part and size are, and the line that names an app in Markdown. The gateway's check, the Markdown converter and the page all
 * ask this, so they cannot come to differ. What a document or a request says is never trusted: each takes anything.
 */

export const APP_BLOCK = "affine:embed-app"

/** An app's id, wherever an app is named: its folder, its address and a note's block. */
export const APP_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,38}$/

export type AppPart = "page" | "panel"

/** Which app a block is, and where in it. */
export interface AppPlace {
  app: string
  /** Below the app's address; `/` is its first page. */
  path: string
  part: AppPart
}

export const APP_PATH_MAX = 200
export const APP_SIZE_MAX = 10_000

/** One name of a path. None starts with a dot, so none is `.` or `..`. */
const NAME = "[A-Za-z0-9_~-][A-Za-z0-9._~-]*"
const PATH = new RegExp(`^/(?:${NAME}(?:/${NAME})*)?$`)
const LINE = new RegExp(`^([a-z0-9-]+)((?:/${NAME})*)(?: (panel))?$`)

export const isAppId = (value: unknown): value is string => typeof value === "string" && APP_ID_PATTERN.test(value)

export const isAppPath = (value: unknown): value is string =>
  typeof value === "string" && value.length <= APP_PATH_MAX && PATH.test(value)

export const isAppPart = (value: unknown): value is AppPart => value === "page" || value === "panel"

/** A width or a height of an app block, in pixels. */
export const isAppSize = (value: unknown): value is number => typeof value === "number" && value >= 0 && value <= APP_SIZE_MAX

/**
 * The app a block's values name, as every reader of a note reads them: no path is `/` and no part is the page. Null where
 * one is not plain. Such a block, which only a stored note can hold, is drawn as one that can't be shown and is in no text.
 */
export function appPlace(app: unknown, path: unknown = "/", part: unknown = "page"): AppPlace | null {
  return isAppId(app) && isAppPath(path) && isAppPart(part) ? { app, path, part } : null
}

/** `meal-prep`, `meal-prep/freezer`, and either with ` panel` for the app's sidebar panel. */
export const appLine = ({ app, path, part }: AppPlace): string =>
  `${app}${path === "/" ? "" : path}${part === "panel" ? " panel" : ""}`

/** The app a line names, or null for words that are no such line, which stay what they were. */
export function readAppLine(words: string): AppPlace | null {
  const found = LINE.exec(words.trim())
  if (!found) return null
  const [, app, below, panel] = found
  return appPlace(app, below || "/", panel ? "panel" : "page")
}
