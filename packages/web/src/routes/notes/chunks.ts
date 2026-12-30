import { preloadable } from "@/lib/preloadable"

// The note list is a chunk of its own: the chat pays for none of it until the Notes section is opened.
export const NotesSidebar = preloadable(() => import("./notes-sidebar"))
