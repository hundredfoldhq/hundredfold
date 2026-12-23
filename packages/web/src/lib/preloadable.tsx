import { lazy, useState, type ComponentType } from "react"

/**
 * A component in a chunk of its own that is drawn at once when the chunk is already here. `lazy()` suspends the first time
 * even then, and React keeps what a Suspense boundary reveals back for 300ms after its fallback was shown, so a view fetched
 * ahead still opened on a third of a second of nothing.
 */
export function preloadable<P extends object>(load: () => Promise<{ default: ComponentType<P> }>) {
  let ready: ComponentType<P> | undefined
  const fetchChunk = async () => {
    const chunk = await load()
    ready = chunk.default
    return chunk
  }
  const Lazy = lazy(fetchChunk) as unknown as ComponentType<P>
  // Chosen once for each mount: the chunk landing later must not swap the component and lose what is on screen.
  function Preloadable(props: P) {
    const [View] = useState<ComponentType<P>>(() => ready ?? Lazy)
    return <View {...props} />
  }
  return Object.assign(Preloadable, { preload: (): Promise<void> => fetchChunk().then(() => {}, () => {}) })
}
