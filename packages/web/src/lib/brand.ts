import { LEGACY_PORTAL_NAME } from "@hundredfold/legacy-names"

/** The product name users see. Names the app builds for itself (storage keys, headers, the
 *  plugin SDK specifier) come from the codename instead (codename.ts); only user-visible strings read from here. */
export const PRODUCT_NAME = "Hundredfold"

/** What the server files the portal (COO) under when `portal.portalName` is unset: the internal
 *  slug of the org root, and the prefix older session titles carry. It never changes with the product name. */
export { LEGACY_PORTAL_NAME }

/** The default brand mark: the sky tile for the rail and onboarding, and the one source of
 *  every app icon (the tab, the PWA and home-screen icons, the desktop and mobile apps, the
 *  marketing site). scripts/brand-icons.mjs derives them all from this file, so change the
 *  mark there and nowhere else. The artwork carries no letters; hundredfold-mark-mono.svg is
 *  the single-colour form for contexts that tint the mark (none draw it yet). */
export const BRAND_MARK_SRC = "/icons/hundredfold-mark.svg"

/** The mark an operator chose in Branding, if any. It wins everywhere the
 *  default mark would be drawn, the tab icon included. */
export function customBrandGlyph(settings: { portalEmoji: string | null }): string | null {
  return settings.portalEmoji?.trim() || null
}
