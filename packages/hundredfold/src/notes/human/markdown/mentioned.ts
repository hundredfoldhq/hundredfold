/**
 * Whether what a writer sent still has a file's address anywhere: as the file, as a link, or only as characters. A file
 * or picture goes only when it has not, so whatever could name one counts.
 */
import type { Root, RootContent } from "mdast"
import { fromMarkdown } from "mdast-util-from-markdown"
import { gfmFromMarkdown } from "mdast-util-gfm"
import { gfm } from "micromark-extension-gfm"

const urlsIn = (node: Root | RootContent): string[] => [
  ...("url" in node ? [node.url] : []),
  ...("children" in node ? (node.children as RootContent[]).flatMap(urlsIn) : []),
]

/** What would make this the start of a longer address than the one looked for. */
const GOES_ON = /[A-Za-z0-9_=-]/

function stands(address: string, text: string): boolean {
  for (let at = text.indexOf(address); at >= 0; at = text.indexOf(address, at + 1)) {
    if (!GOES_ON.test(text.charAt(at + address.length))) return true
  }
  return false
}

/** `parts` are the page's Markdown and each card's, out of the whole text that was sent. */
export function mentions(markdown: string, parts: string[]): (address: string) => boolean {
  let found: { urls: Set<string>; texts: string[] } | null = null
  const read = () => {
    const urls = parts.flatMap((part) => urlsIn(fromMarkdown(part, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] })))
    const unescaped = markdown.replace(/\\(?=[!-/:-@[-`{-~])/g, "").replaceAll("&amp;", "&")
    return { urls: new Set(urls), texts: [markdown, unescaped] }
  }
  return (address) => {
    const { urls, texts } = (found ??= read())
    return urls.has(address) || texts.some((text) => stands(address, text))
  }
}
