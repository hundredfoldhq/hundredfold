/* The Todo page before its Todo has come. On its own so that a phone's screen can draw it before the page has loaded. */
import { TASK_TABS } from "./task-tabs"

export function TaskPageSkeleton({ mobile }: { mobile: boolean }) {
  const pulse =
    "bg-[var(--fill-tertiary)] motion-safe:animate-[skeletonPulse_1.6s_var(--ease-smooth)_infinite]"
  return (
    <div data-testid="task-page-skeleton" className="min-w-0" aria-hidden>
      {mobile && (
        <div data-testid="task-id-skeleton" className={`mb-1 h-[18px] w-14 rounded-md ${pulse}`} />
      )}
      <div
        data-testid="task-title-skeleton"
        className={`${mobile ? "h-[62px] w-[82%]" : "h-[38px] w-[68%]"} rounded-[10px] ${pulse}`}
      />
      <div className={`mt-3 flex ${mobile ? "h-[34px]" : "h-7"} items-center gap-2`}>
        <span className={`h-full w-[92px] rounded-full ${pulse}`} />
        <span className={`h-full w-[116px] rounded-full ${pulse}`} />
        <span className={`h-full w-[84px] rounded-full ${pulse}`} />
      </div>
      {/* A phone folds the properties into a disclosure here; a narrow pane is not measured yet. */}
      {mobile && <div className={`mt-3 h-11 w-28 rounded-full ${pulse}`} />}
      {/* The description, then the one tab row under it. */}
      <div data-testid="task-document-skeleton" className="mt-5 space-y-3">
        <div className={`h-3 w-full rounded-md ${pulse}`} />
        <div className={`h-3 w-[88%] rounded-md ${pulse}`} />
        <div className={`h-3 w-[72%] rounded-md ${pulse}`} />
      </div>
      <div data-testid="task-tabs-skeleton" className={`mt-5 flex ${mobile ? "h-11" : "h-9"} items-center gap-4`}>
        {TASK_TABS.map((tab) => (
          <span key={tab.id} className={`h-3.5 rounded-md ${pulse}`} style={{ width: tab.label.length * 7 + 8 }} />
        ))}
      </div>
    </div>
  )
}
