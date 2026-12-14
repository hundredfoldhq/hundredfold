// Where a raw backdrop filter may live. The web app has no glass: every surface
// is an opaque HeroUI token (--surface, --overlay), so nothing blurs what is
// behind it.
//
// The list is empty and should stay empty. A file that truly cannot do without
// one goes here with a one-line reason; the test fails on an entry whose file no
// longer filters.
/** @type {ReadonlyMap<string, string>} */
export const BACKDROP_BLUR_ALLOWLIST = new Map([])
