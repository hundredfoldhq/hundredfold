/**
 * The document an HTML file is previewed as, in a `sandbox=""` `srcdoc` frame (see `HtmlPreview`). The sandbox is the
 * lock: an opaque origin with no script, so the page reaches neither the app, its storage, the gateway token nor the
 * native bridge. What is left is the network: a page drawn this way must fetch nothing just by being opened. Two
 * things see to that, because neither is enough alone.
 *
 * 1. The page is cleaned before it is framed. It is parsed inert (`DOMParser`, which runs nothing and fetches
 *    nothing), every element and attribute that makes a browser fetch or connect without a click is removed, and the
 *    tree is serialised again. This is what stops a browser's own speculative work, which no policy reliably governs:
 *    a preload scanner fetching `srcset` candidates before the policy applies, a `preconnect` hint opening a
 *    connection. Anything removed here the policy below would have blocked anyway, so the page draws the same.
 * 2. A head of ours goes first, so it is in force before anything of the page's: a policy that blocks every
 *    subresource but inline styles and `data:` pictures, fonts and media (and refuses any base address, one the
 *    cleaning missed included); no referrer; and no DNS prefetching of link hosts.
 *
 * Links are made to work in a frame with no address of its own. A `srcdoc` document resolves addresses against the
 * app's, so an in-page link (`#results`) would load the app's own page into the frame; the cleaning writes it as
 * `about:srcdoc#results`, a scroll within the page. (A base of `about:srcdoc` would do the same, but the native
 * shell's own policy, which the frame inherits, refuses every base.) A relative link has nowhere to go in a preview,
 * so it is unlinked.
 *
 * Neither stops the reader following an absolute link they click: a sandbox without `allow-top-navigation` can still
 * navigate itself, so the linked page shows in the frame, sandboxed the same, with no script and no access to the app.
 *
 * Because the document is ours from its first byte, our head is the first thing in it whatever the file begins with:
 * a file starting with a character the HTML parser does not take for whitespace (a no-break space) cannot push the
 * policy into the body, where it would be ignored. A file written for quirks mode is drawn in standards mode.
 */
export const HTML_PREVIEW_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; media-src data:; base-uri 'none'; form-action 'none'; frame-src 'none'; object-src 'none'; script-src 'none'"

/** Our head, in order. Each is checked for at the front of every parse; see `oursAtFront`. */
const OUR_HEAD = [
  '<meta name="referrer" content="no-referrer">',
  '<meta http-equiv="x-dns-prefetch-control" content="off">',
  `<meta http-equiv="Content-Security-Policy" content="${HTML_PREVIEW_CSP}">`,
]
const DOCTYPE = "<!doctype html>"
const PREFIX = DOCTYPE + OUR_HEAD.join("")

/** What a page that will not settle under cleaning is shown as instead. */
const UNPREVIEWABLE = `${PREFIX}<p>This page cannot be previewed. Its source is under Source.</p>`

/** Elements removed outright: resource hints, stylesheets and icons (`<link>`), a base address, and a head of the page's own. */
function dropsElement(element: Element): boolean {
  const name = element.localName
  if (name === "link" || name === "base") return true
  // A meta of the page's own could undo ours: a looser referrer, DNS prefetching back on, a refresh.
  return name === "meta" && (element.hasAttribute("http-equiv") || element.getAttribute("name")?.trim().toLowerCase() === "referrer")
}

/** Attributes that fetch, connect or embed with no click, kept only when the address is `data:`. */
const FETCHING = new Set(["src", "poster", "data", "background", "lowsrc", "dynsrc", "longdesc", "action", "formaction", "ping", "manifest", "codebase", "archive", "classid", "icon"])
/** Attributes removed whatever they hold: a nested document of its own, or a link's own looser referrer. */
const ALWAYS = new Set(["srcdoc", "referrerpolicy"])

/** Whether `value` is a `data:` address, read as the URL parser reads it (tabs and newlines dropped, leading spaces and controls trimmed). */
function isData(value: string): boolean {
  return value.replace(/[\t\n\r]/g, "").replace(/^[\u0000-\u0020]+/, "").slice(0, 5).toLowerCase() === "data:"
}

/** A `srcset` of one `data:` candidate: no other candidate is possible, since an address in a srcset has no whitespace in it. */
function isDataSrcset(value: string): boolean {
  return /^data:\S*(?:\s+\d*\.?\d+[wxh])?$/i.test(value.trim())
}

/** Whether `element` is a link the reader clicks (whose `href` stays), rather than something that loads its `href`. */
function isLink(element: Element): boolean {
  return element.localName === "a" || (element.localName === "area" && element.namespaceURI === "http://www.w3.org/1999/xhtml")
}

function dropsAttribute(element: Element, attribute: Attr): boolean {
  const name = attribute.localName.toLowerCase()
  if (ALWAYS.has(name)) return true
  if (name === "srcset" || name === "imagesrcset") return !isDataSrcset(attribute.value)
  if (FETCHING.has(name)) return !isData(attribute.value)
  if (name !== "href") return false
  const inPage = attribute.value.trim().startsWith("#")
  // A link keeps an address it can go to: one in the page (rewritten, see `cleanElement`), or an absolute one. A
  // relative one has nowhere to go in a preview (Chromium would blank the frame), so it is no longer a link.
  if (isLink(element)) return !(inPage || isAbsolute(attribute.value))
  // An SVG `<image>`, `<use>` or `<feImage>` loads its `href`; one pointing into the page (`#id`) or at `data:` is drawn.
  return !(inPage || isData(attribute.value))
}

function isAbsolute(value: string): boolean {
  try {
    new URL(value)
    return true
  } catch {
    return false
  }
}

/** `root` and the contents of every `<template>` under it, which a selector does not reach into. */
function* scopes(root: ParentNode): Generator<ParentNode> {
  yield root
  for (const template of Array.from(root.querySelectorAll("template"))) {
    if (template instanceof HTMLTemplateElement) yield* scopes(template.content)
  }
}

let ourHead: Element[] | undefined

/** Whether the first children of `doc`'s head are our head, in order (they are, unless the parse went somewhere unforeseen). */
function oursAtFront(doc: Document): boolean {
  ourHead ??= Array.from(new DOMParser().parseFromString(PREFIX, "text/html").head.children)
  return ourHead.length === OUR_HEAD.length && ourHead.every((element, index) => doc.head.children[index]?.isEqualNode(element))
}

/**
 * Removes from `doc` everything that fetches with no click, sparing our head, and points in-page links at the page; how many things it changed. A
 * `<noscript>` is unwrapped, its contents kept: the frame has no script, so they are drawn either way, but a parser
 * that assumes script is on (a browser's preload scanner) reads them as raw text, and to it markup quoted inside an
 * attribute there (`<p title="</noscript><img srcset=…>">`) would be a tag.
 */
function clean(doc: Document): number {
  const ours = new Set(Array.from(doc.head.children).slice(0, OUR_HEAD.length))
  let removed = 0
  for (const scope of scopes(doc)) {
    for (const element of Array.from(scope.querySelectorAll("*"))) {
      if (!ours.has(element)) removed += cleanElement(element)
    }
  }
  return removed
}

/** Unwraps, removes or strips `element` as `clean` says, and points an in-page link at the page; how many things it changed. */
function cleanElement(element: Element): number {
  if (element.localName === "noscript") {
    element.replaceWith(...Array.from(element.childNodes))
    return 1
  }
  if (dropsElement(element)) {
    element.remove()
    return 1
  }
  let changed = 0
  for (const attribute of Array.from(element.attributes)) {
    if (dropsAttribute(element, attribute)) {
      element.removeAttributeNode(attribute)
      changed++
    } else if (isInPageLink(element, attribute)) {
      attribute.value = `about:srcdoc${attribute.value.trim()}`
      changed++
    }
  }
  return changed
}

/** A link to a place in the page (`#results`), which in a `srcdoc` frame resolves against the app's address. */
function isInPageLink(element: Element, attribute: Attr): boolean {
  return attribute.localName === "href" && isLink(element) && attribute.value.trim().startsWith("#")
}

const parse = (html: string) => new DOMParser().parseFromString(html, "text/html")
const serialise = (doc: Document) => DOCTYPE + doc.documentElement.outerHTML

/**
 * The `srcdoc` for the preview of `html`: the page cleaned under our head. What is returned is always a text whose
 * parse, made exactly as the frame will make it, has nothing left to remove: serialising a cleaned tree and parsing it
 * again can build a different tree from odd markup, so each round checks the text it would return. A page with
 * nothing to remove is framed as written, under our head. One that does not settle in a few rounds is not previewed.
 */
export function htmlPreviewDocument(html: string): string {
  let out = PREFIX + html
  for (let round = 0; round < 4; round++) {
    const doc = parse(out)
    if (!oursAtFront(doc)) return UNPREVIEWABLE
    if (clean(doc) === 0) return out
    out = serialise(doc)
  }
  return UNPREVIEWABLE
}
