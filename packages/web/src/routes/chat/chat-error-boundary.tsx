import React from 'react'
import { PageLayout } from '@/components/page-layout'
import { Button } from '@/components/ui/button'

export class ChatErrorBoundary extends React.Component<{ children: React.ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null }
  static getDerivedStateFromError(error: Error) { return { error } }
  override componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('[ChatErrorBoundary]', error.message, '\nComponent stack:', info.componentStack)
  }
  override render() {
    if (this.state.error) {
      return (
        <PageLayout>
          <div className="flex h-full flex-col items-center justify-center gap-4 p-8 text-center">
            <p className="text-headline font-semibold text-[var(--text-primary)]">Chat crashed</p>
            <pre className="max-w-[min(32rem,100%)] overflow-auto whitespace-pre-wrap wrap-anywhere rounded-[var(--radius-lg)] bg-surface-secondary p-4 text-left text-caption1 text-[var(--text-secondary)]">
              {this.state.error.message}{'\n'}{this.state.error.stack?.split('\n').slice(0, 5).join('\n')}
            </pre>
            <Button className="max-md:min-h-11" onClick={() => { this.setState({ error: null }); window.location.reload() }}>Reload</Button>
          </div>
        </PageLayout>
      )
    }
    return this.props.children
  }
}
