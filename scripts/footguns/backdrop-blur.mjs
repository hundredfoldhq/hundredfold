// The raw-backdrop-blur rule, in its own module so check-footguns.mjs does not grow.
import { BACKDROP_BLUR_ALLOWLIST } from "./backdrop-blur-allowlist.mjs"

export const BACKDROP_BLUR_PATTERN =
  /backdrop-filter|backdropFilter|\bbackdrop-(?:blur|saturate|brightness|contrast|grayscale|hue-rotate|invert|sepia)\b/

export const RAW_BACKDROP_BLUR = {
  name: "raw-backdrop-blur",
  message:
    "a raw backdrop filter in the web app — blur is the costliest thing the compositor does here, and the theme has no glass: every surface is opaque",
  fix: "Draw the surface on an opaque token (var(--surface), var(--overlay), var(--surface-secondary)). A file that truly cannot goes in scripts/footguns/backdrop-blur-allowlist.mjs with a one-line reason.",
  allow: new Set(BACKDROP_BLUR_ALLOWLIST.keys()),
  scans: (relPath) =>
    relPath.startsWith("packages/web/src/") && /\.(?:tsx?|css)$/.test(relPath) && !/\/__tests__\/|\.test\./.test(relPath),
  find: (text) => {
    const found = []
    text.split("\n").forEach((line, index) => {
      if (BACKDROP_BLUR_PATTERN.test(line)) found.push(index + 1)
    })
    return found
  },
}
