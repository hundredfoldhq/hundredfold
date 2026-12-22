import React from "react"

interface ContribBoundaryProps {
  children: React.ReactNode
  /** What is drawn inside: named in the fallback, and tagged onto the console error. */
  id: string
}

/**
 * The wall between an app's render and everything around it. An app that throws degrades to a Retry inside its own
 * slot; the surface hosting it and the rest of the dashboard keep working.
 *
 * Retry clears the error and mounts it again, so a failure that has since gone away (a fetch that succeeds the second
 * time, an app rebuilt from disk) recovers without a page reload.
 */
export class ContribBoundary extends React.Component<ContribBoundaryProps, { error: Error | null }> {
  override state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  override componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error(`[contrib:${this.props.id}]`, error.message, "\nComponent stack:", info.componentStack)
  }

  private readonly retry = () => this.setState({ error: null })

  override render() {
    const { error } = this.state
    if (!error) return this.props.children

    const { id } = this.props
    return (
      <div className="flex flex-col items-start gap-2 rounded-[var(--radius-md)] bg-[var(--fill-tertiary)] p-4">
        <p className="text-[length:var(--text-subheadline)] font-[var(--weight-medium)] text-[var(--system-red)]">
          {id} failed to render
        </p>
        <p className="text-[length:var(--text-caption1)] text-[var(--text-secondary)]">{error.message}</p>
        <button
          type="button"
          onClick={this.retry}
          className="rounded-[var(--radius-md)] bg-[var(--fill-secondary)] px-3 py-1.5 text-[length:var(--text-footnote)] font-[var(--weight-medium)] text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-tertiary)]"
        >
          Retry
        </button>
      </div>
    )
  }
}
