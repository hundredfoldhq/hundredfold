import { lazy, Suspense, type ComponentType } from "react"

type TextView = ComponentType<{ text: string }>

/** What shows until the renderer arrives, and if its chunk cannot be fetched: the words as written, lines kept. A
 *  decision must stay readable and answerable either way. */
function PlainContext({ text }: { text: string }) {
  return <p className="whitespace-pre-wrap">{text}</p>
}

function PlainDetail({ text }: { text: string }) {
  return <>{text}</>
}

function lazyText(pick: (module: typeof import("./decision-markdown")) => TextView, plain: TextView) {
  return lazy(() => import("./decision-markdown").then((module) => ({ default: pick(module) }), () => ({ default: plain })))
}

const ContextMarkdown = lazyText((module) => module.ContextMarkdown, PlainContext)
const DetailMarkdown = lazyText((module) => module.DetailMarkdown, PlainDetail)

export function ContextText({ text }: { text: string }) {
  return (
    <Suspense fallback={<PlainContext text={text} />}>
      <ContextMarkdown text={text} />
    </Suspense>
  )
}

export function DetailText({ text }: { text: string }) {
  return (
    <Suspense fallback={<PlainDetail text={text} />}>
      <DetailMarkdown text={text} />
    </Suspense>
  )
}
