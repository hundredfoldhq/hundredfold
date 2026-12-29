import type { ReactNode } from 'react'
import { FileLinkSessionContext } from '@/components/chat/file-link-session-context'
import { DocView } from '@/components/chat/doc-view'
import { docViewTestId } from '@/components/chat/doc-view-test-id'
import type { DocTabRef } from './tab-kind'
import { dragRegionProps } from '@/components/shell/window-chrome/window-chrome'

/**
 * A pane that holds only documents: a file, a Todo or a sub-agent's conversation dragged out of a chat's strip to its own side of
 * the grid. Its header is its group's tab strip, whether it holds one tab or several, which is what a
 * tab is dragged back into a chat's strip from. The shown document fills the rest, as it does over a chat.
 */
export function DocPane({ doc, header, active }: { doc: DocTabRef; header: ReactNode; active: boolean }) {
  return (
    <FileLinkSessionContext.Provider value={doc.kind === 'file' ? doc.file.sessionId : null}>
      <div data-testid={doc.kind === 'file' ? 'file-pane' : 'doc-pane'} data-doc-pane-kind={doc.kind} data-doc-pane-active={String(active)} className="group/doc-pane flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg)]">
        <div data-pane-bar data-window-top-row="" {...dragRegionProps()} className="flex h-[34px] shrink-0 items-stretch">{header}</div>
        <div data-testid={docViewTestId(doc)} className="relative flex min-h-0 flex-1 flex-col">
          <DocView doc={doc} />
        </div>
      </div>
    </FileLinkSessionContext.Provider>
  )
}
