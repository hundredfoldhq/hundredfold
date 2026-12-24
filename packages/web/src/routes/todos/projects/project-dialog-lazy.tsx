import { lazy, Suspense, type ComponentProps } from "react"
import { LoadBoundary } from "@/components/ui/lazy-overlay"
import type { NewProjectDialog, ProjectDialog } from "./project-dialog"

/* The project forms load when one is asked for: the board's chunk has no room for them. */

const load = () => import("./project-dialog")
const NewForm = lazy(() => load().then((module) => ({ default: module.NewProjectDialog })))
const EditForm = lazy(() => load().then((module) => ({ default: module.ProjectDialog })))

export function LazyNewProjectDialog(props: ComponentProps<typeof NewProjectDialog>) {
  return (
    <LoadBoundary what="The new project form" onFailed={props.onClose}>
      <Suspense fallback={null}>
        <NewForm {...props} />
      </Suspense>
    </LoadBoundary>
  )
}

export function LazyProjectDialog(props: ComponentProps<typeof ProjectDialog>) {
  return (
    <LoadBoundary what="The project form" onFailed={props.onClose}>
      <Suspense fallback={null}>
        <EditForm {...props} />
      </Suspense>
    </LoadBoundary>
  )
}
