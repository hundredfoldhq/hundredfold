import React from 'react'
import { buildFileReadRequest } from '@/lib/file-read-request'
import { useFileLinkSession } from '@/components/chat/file-link-session-context'
import { useOpenFile } from '@/components/chat/file-open-context'
import { useOptionalNavigate } from '@/hooks/use-optional-navigate'
import { isInstalledApp, wantsBrowserTab } from '@/lib/app-shell'
import { useFileReachable } from '@/lib/file-reachability'

// Bare paths stay deliberately narrow: optional ~/ or / prefix, ≥1
// slash-separated segment, and a short extension. Backticked paths may use the
// viewer's supported roots and broader filename characters; the backticks give
// that form an unambiguous boundary without making ordinary prose linkable.
export const FILE_PATH_CORE = String.raw`(?:~\/|\/)?[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+\.[A-Za-z0-9]{1,8}`
const FILE_PATH_RE = new RegExp(`^${FILE_PATH_CORE}$`)
const SUPPORTED_VIEWER_ROOT_RE = /^(?:knowledge|docs|files|uploads)\//

/** The `/file` viewer URL for a chat path, or null when it cannot be opened.
 *  With a session, every path is read where that session runs (a remote
 *  agent's `docs/x.md` is its repo's, not the instance's). Without one, only
 *  instance-root paths can be opened, so anything else stays plain text. */
function buildChatFileLink(path: string, sessionId: string | null): { trimmed: string; href: string } | null {
  const trimmed = path.trim()
  if (!isFilePath(trimmed)) return null
  const href = `/file?path=${encodeURIComponent(trimmed)}`
  if (sessionId) return { trimmed, href: `${href}&session=${encodeURIComponent(sessionId)}` }
  return SUPPORTED_VIEWER_ROOT_RE.test(trimmed) ? { trimmed, href } : null
}

/** Whether `s` is shaped like a linkable file path (session-independent). */
export function isFilePath(s: string): boolean {
  const trimmed = s.trim()
  return SUPPORTED_VIEWER_ROOT_RE.test(trimmed) ? buildFileReadRequest(trimmed).ok : FILE_PATH_RE.test(trimmed)
}

const PATH_CLASS = 'text-[var(--system-blue)] underline decoration-[var(--system-blue)]/40 hover:decoration-[var(--system-blue)] underline-offset-2 font-[family-name:var(--font-code)] text-[0.88em]'

// Render a file path as a clean clickable link, once the gateway says it opens;
// until then, and for one that does not, `fallback` (the path as plain text). A plain click opens the file
// inside the app — a tab beside the chat it was clicked in — when the chat page
// provides an opener, and otherwise as the /file page in this window (a history
// entry, so back returns). A modified or middle click on a browser takes the
// href to a new browser tab, so the chat stays where it is; an installed app has
// no browser tab to give, so there it stays in the app too.
// Monospace + blue underline (no code-box background — that looked like an empty highlight).
function FileLink({ path, fallback = path, label = path }: { path: string; fallback?: React.ReactNode; label?: React.ReactNode }) {
  const sessionId = useFileLinkSession()
  const openFile = useOpenFile()
  const navigate = useOptionalNavigate()
  const link = buildChatFileLink(path, sessionId)
  const reachable = useFileReachable(link?.trimmed ?? null, sessionId)
  if (!link || !reachable) return fallback
  const { trimmed, href } = link
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      title={openFile || navigate ? `Open ${trimmed}` : `Open ${trimmed} in a new tab`}
      onClick={(event) => {
        if (wantsBrowserTab(event) && !isInstalledApp()) return
        if (openFile?.(trimmed, sessionId)) {
          event.preventDefault()
        } else if (navigate) {
          event.preventDefault()
          navigate(href)
        }
      }}
      // A path reads as code; a Markdown link's own words read like any other link.
      className={label === path ? PATH_CLASS : 'text-[var(--system-blue)] underline underline-offset-2'}
    >
      {label}
    </a>
  )
}

export function renderPathLink(p: string, key: React.Key, fallback?: React.ReactNode): React.ReactNode {
  return <FileLink key={key} path={p} fallback={fallback} />
}

/** A Markdown link whose target is a file path, not an address: a file link when it opens, else its words. */
export function renderFileTargetLink(href: string, label: React.ReactNode): React.ReactNode | null {
  let path: string
  try {
    path = decodeURIComponent(href)
  } catch {
    return null
  }
  return isFilePath(path) ? <FileLink path={path} label={label} fallback={label} /> : null
}
