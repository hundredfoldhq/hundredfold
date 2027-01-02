import { Component, type ErrorInfo, type ReactNode } from 'react'
import { LoadFailed } from '@/components/phone-stack/screen-pending'

/** What fails on a screen fails in it, under whatever of its header is drawn outside this, and the way back stays. */
export class ScreenBoundary extends Component<{ noun: string; head?: ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[ScreenBoundary]', error.message, '\nComponent stack:', info.componentStack)
  }
  override render() {
    if (!this.state.failed) return this.props.children
    return (
      <div data-shell="sheet" className="relative flex h-full min-h-0 flex-1 flex-col">
        {this.props.head}
        <LoadFailed noun={this.props.noun} />
      </div>
    )
  }
}
