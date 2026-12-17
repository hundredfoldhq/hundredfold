import type { GatewayFileRef } from "@/lib/gateway-file"

/**
 * The pictures that were shown together (the screenshots of one comment, the images of a Todo's attachment list),
 * so the viewer that opens one of them can step to the others. The viewer is reached by a tab id or a route that
 * names one file and nothing else, so the group travels beside it: the opener files it here, the viewer looks it up
 * by the address it was given. A viewer opened any other way (a reload, a link) finds nothing and shows one picture.
 */

const MAX_REMEMBERED = 400
const groups = new Map<string, readonly GatewayFileRef[]>()

/** Files `files`, in order, as one group. Fewer than two pictures are no group, and drop any older one for the same address. */
export function rememberGallery(files: readonly GatewayFileRef[]): void {
  const unique = files.filter((file, index) => files.findIndex((other) => other.url === file.url) === index)
  for (const file of unique) groups.delete(file.url)
  if (unique.length < 2) return
  for (const file of unique) groups.set(file.url, unique)
  // Oldest first: a Map iterates in insertion order.
  for (const url of groups.keys()) {
    if (groups.size <= MAX_REMEMBERED) break
    groups.delete(url)
  }
}

/** The group `url` was shown in, in order and including itself; just itself when it was shown alone. */
export function galleryOf(file: GatewayFileRef): readonly GatewayFileRef[] {
  const group = groups.get(file.url)
  return group && group.some((member) => member.url === file.url) ? group : [file]
}

/** Forgets every group; for tests. */
export function clearGalleries(): void {
  groups.clear()
}
