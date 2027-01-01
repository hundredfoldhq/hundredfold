// While a note's own title is in view, the phone's app bar does not say it a second time (chat-tabs reads the mark).
import { useEffect, useRef, type ReactNode } from "react"

const MARK = "data-note-title-shown"
const showing = new Set<object>()

function see(key: object, seen: boolean): void {
  if (seen) showing.add(key)
  else showing.delete(key)
  document.documentElement.toggleAttribute(MARK, showing.size > 0)
}

export function SeenTitle({ children }: { children: ReactNode }) {
  const element = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const node = element.current
    if (!node || typeof IntersectionObserver === "undefined") return
    const key = {}
    const observer = new IntersectionObserver((entries) => see(key, entries.at(-1)!.isIntersecting))
    observer.observe(node)
    return () => {
      observer.disconnect()
      see(key, false)
    }
  }, [])
  return <div ref={element} className="pl-[9px]">{children}</div>
}
