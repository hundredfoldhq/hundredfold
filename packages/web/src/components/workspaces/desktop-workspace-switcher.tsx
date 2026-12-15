import { useWorkspaces } from "@/hooks/use-workspaces"
import { nativeBridge } from "@/platform/native-bridge"
import { WorkspaceSwitcher } from "./workspace-menu"
import { NativeWorkspaceNotice } from "./workspace-title"

/**
 * The current workspace's name at the top of the desktop sidebar, opening the workspace menu.
 *
 * It is the same launcher the status bar and the phone use, with the name as its trigger, so a
 * switch, an added gateway and a removal behave exactly as they do there. It is self-contained:
 * it takes the width it is given and carries no window-chrome offsets of its own.
 *
 * A browser shows it only once its gateway has listed a current workspace, as the phone's title
 * does: the browser offers workspaces where the gateway serves them and nowhere else.
 */
export function DesktopWorkspaceSwitcher() {
  return nativeBridge() ? <NativeDesktopWorkspaceSwitcher /> : <BrowserDesktopWorkspaceSwitcher />
}

function NativeDesktopWorkspaceSwitcher() {
  return (
    <div data-testid="desktop-workspace-switcher" className="mb-2 min-w-0">
      <WorkspaceSwitcher trigger="title" className="w-full" />
      <NativeWorkspaceNotice />
    </div>
  )
}

function BrowserDesktopWorkspaceSwitcher() {
  const { data } = useWorkspaces()
  if (!data?.some((workspace) => workspace.current)) return null
  return (
    <div data-testid="desktop-workspace-switcher" className="mb-2 min-w-0">
      <WorkspaceSwitcher trigger="title" className="w-full" />
    </div>
  )
}
