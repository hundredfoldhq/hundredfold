// The note's text, drawn from the first answer while the editor loads (P9), in the editor's column and spacing, so
// that the words stay where they are when it takes their place. Nothing of it is fetched from anywhere: a picture is
// its description until the editor draws the note.
import { memo, useMemo } from "react"
import ReactMarkdown, { type Components, type Options } from "react-markdown"
import remarkGfm from "remark-gfm"
import { readAppLine } from "@hundredfold/gateway-events"
import { AppBox } from "./apps/first-box"
import type { OpenedNote } from "./api"

interface Node {
  type: string
  url?: string
  alt?: string | null
  value?: string
  lang?: string | null
  meta?: string | null
  data?: unknown
  children?: Node[]
}

/**
 * `own`: the note's own pictures stay, as an earlier version shows them: it has no editor coming to draw them. A list is
 * the addresses that stay, for a note that is not made yet.
 */
function withoutPictures({ own }: { own?: boolean | readonly string[] } = {}) {
  const kept = (url: string) => (typeof own === "object" ? own.includes(url) : own === true && url.startsWith("/api/human-notes/"))
  const stays = (node: Node) => node.type === "image" && node.url !== undefined && kept(node.url)
  const replace = (node: Node): void => {
    node.children?.forEach((child, index) => {
      if ((child.type === "image" || child.type === "imageReference") && !stays(child)) node.children![index] = { type: "text", value: child.alt || "Picture" }
      else replace(child)
    })
  }
  return replace
}

/** One line that names an app, in a block that says `app` and no more: somebody's own code in a language called that stays code. */
const isApp = ({ type, lang, meta, value = "" }: Node) => type === "code" && lang === "app" && !meta && !value.includes("\n") && readAppLine(value) !== null

/** An `app` block is the box of its app. They are counted, since their sizes are told in this order. */
function withApps() {
  return (root: Node): void => {
    let count = 0
    const replace = (node: Node): void => {
      node.children?.forEach((child, index) => {
        if (!isApp(child)) return replace(child)
        node.children![index] = { type: "noteApp", data: { hName: "div", hProperties: { dataApp: child.value, dataAt: String(count++) } } }
      })
    }
    replace(root)
  }
}

const PLUGINS = [remarkGfm, withoutPictures, withApps]
const keeping = (own: true | readonly string[]): Options["remarkPlugins"] => [remarkGfm, [withoutPictures, { own }], withApps]

/** The editor's column (see the title above it), and the room its blocks leave beside their text. */
export const NOTE_COLUMN = "mx-auto w-full max-w-[720px] px-6"

const HEADING = "mb-[9px] mt-[15px] font-[var(--weight-semibold)]"

// The list marks as the editor draws them, so that none changes its look when the editor takes over.
const BULLETS = "[&>li:not(.task-list-item)]:before:absolute [&>li:not(.task-list-item)]:before:-left-[21px] [&>li:not(.task-list-item)]:before:top-[9px] [&>li:not(.task-list-item)]:before:size-1.5 [&>li:not(.task-list-item)]:before:rounded-full [&>li:not(.task-list-item)]:before:border [&>li:not(.task-list-item)]:before:border-[var(--accent)] [&>li:not(.task-list-item)]:before:content-['']"
/** Filled at the first level of a list, a ring below it. */
/** The editor leaves no room above a list, and a paragraph's worth below it. */
const LIST_ROOM = "mx-0 mb-2 mt-0 first:-mt-2 [li_&]:mb-0 [li_&]:pl-6"
const LIST = `${LIST_ROOM} list-none pl-4 ${BULLETS} [&>li]:before:bg-[var(--accent)] [li_&>li]:before:!bg-transparent`

const BOX = "M6 3.25A2.75 2.75 0 0 0 3.25 6v12A2.75 2.75 0 0 0 6 20.75h12A2.75 2.75 0 0 0 20.75 18V6A2.75 2.75 0 0 0 18 3.25zM4.75 6c0-.69.56-1.25 1.25-1.25h12c.69 0 1.25.56 1.25 1.25v12c0 .69-.56 1.25-1.25 1.25H6c-.69 0-1.25-.56-1.25-1.25z"
const TICKED = "M3.25 6A2.75 2.75 0 0 1 6 3.25h12A2.75 2.75 0 0 1 20.75 6v12A2.75 2.75 0 0 1 18 20.75H6A2.75 2.75 0 0 1 3.25 18zm13.28 3.53a.75.75 0 0 0-1.06-1.06l-4.97 4.97-1.47-1.47a.75.75 0 0 0-1.06 1.06l2 2a.75.75 0 0 0 1.06 0z"

function TickBox({ checked }: { checked?: boolean }) {
  return (
    <svg role="img" aria-label={checked ? "Done" : "To do"} data-done={checked || undefined} viewBox="0 0 24 24" className={`absolute -left-[25px] top-0.5 size-5 ${checked ? "text-[#1E96EB]" : "text-[var(--text-secondary)]"}`}>
      <path fill="currentColor" fillRule="evenodd" clipRule="evenodd" d={checked ? TICKED : BOX} />
    </svg>
  )
}

const COMPONENTS: Components = {
  p: ({ children }) => <p className="m-0 mb-2">{children}</p>,
  h1: ({ children }) => <h2 className={`${HEADING} text-[28px] leading-10`}>{children}</h2>,
  h2: ({ children }) => <h3 className={`${HEADING} text-[22px] leading-8`}>{children}</h3>,
  h3: ({ children }) => <h4 className={`${HEADING} text-[20px] leading-7`}>{children}</h4>,
  h4: ({ children }) => <h5 className={`${HEADING} text-[18px] leading-6`}>{children}</h5>,
  ul: ({ children }) => <ul className={LIST}>{children}</ul>,
  ol: ({ children }) => <ol className={`${LIST_ROOM} list-decimal pl-4 marker:text-[var(--accent)]`}>{children}</ol>,
  li: ({ children, className }) => <li className={`relative py-px ${className === "task-list-item" ? "task-list-item list-none [&:has(>[data-done])]:text-[var(--text-secondary)]" : ""}`}>{children}</li>,
  input: ({ checked }) => <TickBox checked={checked} />,
  blockquote: ({ children }) => <blockquote className="m-0 mb-2 border-l-2 border-[var(--separator)] pb-1 pl-4 pt-3">{children}</blockquote>,
  pre: ({ children }) => <pre className="mb-2 overflow-x-auto rounded-[var(--radius-md)] bg-[var(--fill-tertiary)] p-4 font-mono text-[length:var(--text-footnote)]">{children}</pre>,
  // The note draws a table's first row as it does the others, so this does too.
  table: ({ children }) => <table className="mb-2 w-full border-collapse [&_td]:border [&_td]:border-[var(--separator)] [&_td]:px-2 [&_th]:border [&_th]:border-[var(--separator)] [&_th]:px-2 [&_th]:text-left [&_th]:font-normal">{children}</table>,
  a: ({ children, href }) => <a href={href} target="_blank" rel="noreferrer noopener" className="text-[var(--accent)] underline">{children}</a>,
}

/** Kept from render to render: reading a long note's Markdown again takes long enough to hold the editor back. */
export const NoteWords = memo(function NoteWords({ markdown, pictures, apps }: { markdown: string | null | undefined; pictures?: true | readonly string[]; apps?: OpenedNote["apps"] }) {
  const plugins = useMemo(() => (pictures ? keeping(pictures) : PLUGINS), [pictures])
  const components = useMemo<Components>(() => ({ ...COMPONENTS, div: ({ node }) => <AppBox line={String(node?.properties.dataApp)} size={apps?.[Number(node?.properties.dataAt)]} /> }), [apps])
  if (markdown === null) return <p className="m-0 pl-[9px] pt-2 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">The words will show when the editor is ready.</p>
  markdown ??= ""
  return (
    <div className="break-words pl-[9px] pt-2 text-[14px] leading-[22px] text-[var(--text-primary)]">
      <ReactMarkdown remarkPlugins={plugins} components={components}>{markdown}</ReactMarkdown>
    </div>
  )
})
