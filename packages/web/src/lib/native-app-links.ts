/**
 * Following the links the native app is opened with (specs/023-app-links/design.md). The shell holds the newest one;
 * the page takes it at startup and whenever one is waiting. What a link means is `decideAppLink`, and the format is
 * `app-link.ts`.
 */
import { readAppLink } from "./app-link"
import { matchAppRoute } from "./app-routes"
import { nativeGatewayProfiles, selectNativeGatewayProfile } from "./native-gateway-bootstrap"
import type { NativeGatewayProfiles } from "./native-gateway-profiles"
import { forgetLinkTarget, pageIsRestarting, rememberLinkTarget } from "./native-link-target"
import { holdNotice } from "./notices"
import { restartPage } from "./restart-page"
import { nativeBridge, type NativeLinks } from "@/platform/native-bridge"

/** How long a notice about a link stays. */
const NOTICE_MS = 10_000

export type LinkDecision =
  /** A page of the gateway in use. */
  | { kind: "navigate"; path: string }
  /** A page of another paired gateway. */
  | { kind: "switch"; profileId: string; path: string }
  | { kind: "browser"; address: string }
  | { kind: "unpaired"; host: string }
  | { kind: "ignore" }

export interface LinkProfiles {
  profiles: readonly { id: string; origin: string }[]
  /** The gateway in use, or the one being switched to. */
  activeId?: string
}

/** What a link handed to the app does, given the gateways it is paired with. */
export function decideAppLink(raw: string, { profiles, activeId }: LinkProfiles): LinkDecision {
  const link = readAppLink(raw)
  if (!link) return { kind: "ignore" }
  if (link.kind === "elsewhere") return { kind: "browser", address: link.address }
  if (link.kind === "route") {
    const [pathname = ""] = link.path.split("?")
    return matchAppRoute(pathname) ? { kind: "navigate", path: link.path } : { kind: "ignore" }
  }
  const paired = profiles.filter((profile) => profile.origin === link.origin)
  const gateway = paired.find((profile) => profile.id === activeId) ?? paired[0]
  if (!gateway) {
    return link.via === "https"
      ? { kind: "browser", address: link.address }
      : { kind: "unpaired", host: new URL(link.origin).host }
  }
  return gateway.id === activeId
    ? { kind: "navigate", path: link.path }
    : { kind: "switch", profileId: gateway.id, path: link.path }
}

/** Moves the running app to a path of its own. */
export type LinkNavigator = (path: string, options: { replace: boolean }) => void

interface Follower {
  links: NativeLinks
  profiles: NativeGatewayProfiles | undefined
  navigate: LinkNavigator
}

/**
 * Opens `path` on the gateway `profileId`, switching to it first if it is not the one in use. Where the switch ends
 * with the page starting again, the page starts on `path`; otherwise the router is sent there now, which also holds
 * while the pairing screen is showing. Resolves once the gateway has been switched.
 */
async function openOn(follower: Follower, profileId: string, path: string, replace: boolean): Promise<void> {
  const { profiles, navigate } = follower
  const restarts = profiles?.restartsOn(profileId) ?? false
  const target = restarts ? rememberLinkTarget({ profileId, path }) : undefined
  if (!restarts) {
    forgetLinkTarget()
    navigate(path, { replace })
  }
  if (!profiles || profiles.nextActiveId() === profileId) return
  // A gateway that does not answer says so on its own screen; the address stays set for when it does.
  await selectNativeGatewayProfile(profileId).catch(() => {})
  // A switch that failed, or that another choice replaced, must not send a later one to this page.
  if (target && profiles.nextActiveId() !== profileId) forgetLinkTarget(target)
}

function openInBrowser(links: NativeLinks, address: string): void {
  void links.openInBrowser({ url: address }).catch(() => {
    holdNotice({ title: "No browser could open the link", level: "warning" }, NOTICE_MS)
  })
}

/** Goes to `path` of the gateway `profileId`; with none paired yet, of whatever this page is on. */
async function goTo(follower: Follower, profileId: string | undefined, path: string, startup: boolean): Promise<void> {
  const { profiles, navigate } = follower
  if (!profileId) return navigate(path, { replace: startup })
  // The person may have switched gateways while the link was on its way here, and this page is already leaving. A
  // page of the gateway it starts on can still be asked for; anything else would act on both pages at once.
  if (pageIsRestarting()) {
    if (profileId === profiles?.nextActiveId()) restartPage(path)
    return
  }
  const opened = openOn(follower, profileId, path, startup)
  // A switch that ends this page is waited for: the next link is then left for the page that starts, and at startup
  // nothing of the gateway being left is shown. A gateway that stays in this page is not waited on.
  if (profiles?.restartsOn(profileId)) await opened
}

async function follow(follower: Follower, startup: boolean): Promise<void> {
  // A page about to start again leaves the link for the one that starts.
  if (pageIsRestarting()) return
  const { links, profiles } = follower
  const raw = await links.take()
  if (raw === null) return
  const inUse = profiles?.nextActiveId()
  const decision = decideAppLink(raw, { profiles: profiles?.snapshot().profiles ?? [], activeId: inUse })
  switch (decision.kind) {
    case "navigate":
      return goTo(follower, inUse, decision.path, startup)
    case "switch":
      return goTo(follower, decision.profileId, decision.path, startup)
    case "browser":
      return openInBrowser(links, decision.address)
    case "unpaired":
      return holdNotice({ title: `This app is not paired with ${decision.host}`, level: "warning" }, NOTICE_MS)
  }
}

/**
 * Takes the link that started the app, then each one that arrives. Resolves once the startup link has been acted on;
 * a shell without `links` does nothing.
 */
export async function followAppLinks(navigate: LinkNavigator): Promise<void> {
  const links = nativeBridge()?.links
  if (!links) return
  const follower: Follower = { links, profiles: nativeGatewayProfiles(), navigate }
  // One link at a time, in the order they were told: the last one then wins.
  let following: Promise<void> = Promise.resolve()
  const run = (startup: boolean) =>
    (following = following.then(() => follow(follower, startup)).catch(() => {
      // The link itself is left out: it may hold something private.
      console.warn("[app-links] a link could not be followed")
    }))
  // Listening before the first take: a link that arrives between the two is still told.
  await links.onWaiting(() => void run(false)).catch(() => {
    console.warn("[app-links] the app cannot hear of links while it runs")
  })
  await run(true)
}
