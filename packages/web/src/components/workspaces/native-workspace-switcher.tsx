import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react"
import type { WorkspaceInfo } from "@/lib/api"
import { nativeGatewayProfiles } from "@/lib/native-gateway-bootstrap"
import type { NativeGatewayProbe } from "@/lib/native-gateway-profiles"
import { nativeErrorMessage } from "@/lib/native-error"
import { NativePairingDialog } from "@/components/auth/native-pairing-screen"

type LauncherProps = {
  className?: string
  workspaces: WorkspaceInfo[]
  onAdd: () => void
  onStart: (workspace: WorkspaceInfo) => void
  onOpen?: (workspace: WorkspaceInfo) => void
  onRemove?: (workspace: WorkspaceInfo) => void
  startingId?: string
  startError?: { id: string; message: string } | null
  addLabel?: string
  onOpenChange?: (open: boolean) => void
}

type Profiles = NonNullable<ReturnType<typeof nativeGatewayProfiles>>
type Snapshot = ReturnType<Profiles["snapshot"]>

/** What the menu says about a gateway the app is not on: only a check can know, so until one has answered it says nothing against it. */
function warningFor(profileId: string, snapshot: Snapshot, probe: NativeGatewayProbe | undefined): string | undefined {
  if (snapshot.failedProfileId === profileId) return snapshot.error ?? "Unreachable"
  return probe === "unpaired" ? "Pair again" : undefined
}

function workspacesFrom(snapshot: Snapshot, probes: Record<string, NativeGatewayProbe>): WorkspaceInfo[] {
  return snapshot.profiles.map((profile) => {
    const current = profile.id === snapshot.activeId
    const probe = current ? undefined : probes[profile.id]
    return {
      id: profile.id,
      name: profile.name,
      displayName: profile.name,
      port: Number(new URL(profile.origin).port),
      running: probe !== "offline",
      current,
      switchUrl: profile.origin,
      warning: warningFor(profile.id, snapshot, probe),
    }
  })
}

/**
 * Whether the other paired gateways answer. It is asked when the menu opens, not on a timer:
 * nothing is sent to a gateway the person is not looking at. The latest check wins.
 */
function useGatewayProbes(profiles: Profiles) {
  const [probes, setProbes] = useState<Record<string, NativeGatewayProbe>>({})
  const checking = useRef(0)
  const check = useCallback(() => {
    const generation = ++checking.current
    const state = profiles.snapshot()
    for (const profile of state.profiles) {
      if (profile.id === state.activeId) continue
      void profiles.probe(profile.id).then((result) => {
        if (checking.current === generation) setProbes((current) => ({ ...current, [profile.id]: result }))
      })
    }
  }, [profiles])
  useEffect(() => () => { checking.current += 1 }, [])
  return { probes, check }
}

export function NativeWorkspaceSwitcher({
  className,
  Launcher,
}: {
  className?: string
  Launcher: React.ComponentType<LauncherProps>
}) {
  const profiles = nativeGatewayProfiles()!
  const snapshot = useSyncExternalStore(profiles.subscribe, profiles.snapshot, profiles.snapshot)
  const [pairing, setPairing] = useState(false)
  const [error, setError] = useState<{ id: string; message: string } | null>(null)
  const { probes, check } = useGatewayProbes(profiles)
  const workspaces = workspacesFrom(snapshot, probes)

  async function select(workspace: WorkspaceInfo) {
    setError(null)
    try {
      await profiles.select(workspace.id)
    } catch (reason) {
      setError({ id: workspace.id, message: nativeErrorMessage(reason, "Gateway is unreachable") })
    }
  }

  async function remove(workspace: WorkspaceInfo) {
    setError(null)
    try {
      await profiles.remove(workspace.id)
    } catch (reason) {
      setError({ id: workspace.id, message: nativeErrorMessage(reason, "Gateway could not be removed") })
    }
  }

  return (
    <>
      <Launcher
        className={className}
        workspaces={workspaces}
        onAdd={() => setPairing(true)}
        onStart={(workspace) => void select(workspace)}
        onOpen={(workspace) => void select(workspace)}
        onRemove={(workspace) => void remove(workspace)}
        startingId={snapshot.switchingProfileId}
        startError={error}
        addLabel="Add gateway"
        onOpenChange={(open) => { if (open) check() }}
      />
      <NativePairingDialog open={pairing} onOpenChange={setPairing} />
    </>
  )
}
