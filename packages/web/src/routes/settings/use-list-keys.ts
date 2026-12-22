import { useRef } from "react"

/**
 * A React key for each item of a list whose items have nothing stable to be keyed
 * by. A key stays with its item when an earlier one is removed, so long as the
 * removal is reported through `remove`.
 */
export function useListKeys(count: number) {
  const keys = useRef<number[]>([])
  const next = useRef(0)
  while (keys.current.length < count) keys.current.push(next.current++)
  keys.current.length = count

  return {
    keys: keys.current,
    /** Where the item with this key is now, or -1 once it is gone. */
    indexOf: (key: number) => keys.current.indexOf(key),
    remove: (index: number) => {
      keys.current.splice(index, 1)
    },
  }
}
