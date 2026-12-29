import { useLocation } from 'react-router-dom'
import { PageLayout } from '@/components/page-layout'
import { AppView } from './app-view'
import { matchCustomAppPath } from './app-tabs'

/** An app's full view at its own address, where the workspace does not draw it as a tab. */
export default function AppRoutePage() {
  const match = matchCustomAppPath(useLocation().pathname)
  if (!match) return null
  return (
    <PageLayout>
      <div className="flex h-full min-h-0 flex-col overflow-y-auto p-4" data-scrollable data-app-view={match.ref.appId}>
        <AppView appId={match.ref.appId} part="page" path={match.state?.path ?? '/'} />
      </div>
    </PageLayout>
  )
}
