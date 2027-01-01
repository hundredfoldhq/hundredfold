// The note's text, drawn from the first answer while the editor loads (P9), in the editor's column and spacing, so
// that the words stay where they are when it takes their place. Nothing of it is fetched from anywhere: a picture is
// its description until the editor draws the note.
import { memo } from "react"
import ReactMarkdown, { type Components } from "react-markdown"
import remarkGfm from "remark-gfm"

interface Node {
  type: string
  alt?: string | null
  value?: string
  children?: Node[]
}

function withoutPictures() {
  const replace = (node: Node): void => {
    node.children?.forEach((child, index) => {
      if (child.type === "image" || child.type === "imageReference") node.children![index] = { type: "text", value: child.alt || "Picture" }
      else replace(child)
    })
  }
  return replace
}

const PLUGINS = [remarkGfm, withoutPictures]

/** The editor's column (see the title above it), and the room its blocks leave beside their text. */
export const NOTE_COLUMN = "mx-auto w-full max-w-[720px] px-6"

const HEADING = "mb-[9px] mt-[15px] font-[var(--weight-semibold)]"

const COMPONENTS: Components = {
  p: ({ children }) => <p className="m-0 mb-2">{children}</p>,
  h1: ({ children }) => <h2 className={`${HEADING} text-[26px] leading-9`}>{children}</h2>,
  h2: ({ children }) => <h3 className={`${HEADING} text-[22px] leading-8`}>{children}</h3>,
  h3: ({ children }) => <h4 className={`${HEADING} text-[20px] leading-7`}>{children}</h4>,
  h4: ({ children }) => <h5 className={`${HEADING} text-[18px] leading-6`}>{children}</h5>,
  ul: ({ children }) => <ul className="m-0 list-disc pl-4">{children}</ul>,
  ol: ({ children }) => <ol className="m-0 list-decimal pl-4">{children}</ol>,
  li: ({ children, className }) => <li className={`relative py-px ${className === "task-list-item" ? "list-none" : ""}`}>{children}</li>,
  input: ({ checked }) => <input type="checkbox" checked={!!checked} readOnly aria-label={checked ? "Done" : "To do"} className="absolute -left-[22px] top-1 m-0 size-3.5" />,
  blockquote: ({ children }) => <blockquote className="m-0 mb-2 border-l-2 border-[var(--separator)] pl-4">{children}</blockquote>,
  pre: ({ children }) => <pre className="mb-2 overflow-x-auto rounded-[var(--radius-md)] bg-[var(--fill-tertiary)] p-4 font-mono text-[length:var(--text-footnote)]">{children}</pre>,
  table: ({ children }) => <table className="mb-2 w-full border-collapse [&_td]:border [&_td]:border-[var(--separator)] [&_td]:px-2 [&_th]:border [&_th]:border-[var(--separator)] [&_th]:px-2 [&_th]:text-left">{children}</table>,
  a: ({ children, href }) => <a href={href} target="_blank" rel="noreferrer noopener" className="text-[var(--accent)] underline">{children}</a>,
}

/** Kept from render to render: reading a long note's Markdown again takes long enough to hold the editor back. */
export const NoteWords = memo(function NoteWords({ markdown }: { markdown: string }) {
  return (
    <div className="break-words pl-[9px] pt-[10px] text-[14px] leading-[22px] text-[var(--text-primary)]">
      <ReactMarkdown remarkPlugins={PLUGINS} components={COMPONENTS}>{markdown}</ReactMarkdown>
    </div>
  )
})
