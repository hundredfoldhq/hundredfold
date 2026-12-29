/**
 * `links:set <host>...`: makes the next iPhone or Android build take that gateway's `https` links
 * (specs/023-app-links/design.md). With no host it puts the tree back, the block a build left in the
 * Android manifest included.
 *
 * It writes the two git-ignored platform configs the Tauri CLI merges by itself, and the iPhone entitlement. The
 * deep-link plugin rewrites that entitlement while it builds, and Xcode fails a build whose entitlements change
 * under it, so the file is written here, beforehand, byte for byte as the plugin would.
 */
import { readFile, rm, writeFile } from "node:fs/promises"
import { dirname, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

export const IOS_CONFIG = "src-tauri/tauri.ios.conf.json"
export const ANDROID_CONFIG = "src-tauri/tauri.android.conf.json"
export const ENTITLEMENTS = "src-tauri/gen/apple/hundredfold-shell_iOS/hundredfold-shell_iOS.entitlements"

export const MANIFEST = "src-tauri/gen/android/app/src/main/AndroidManifest.xml"
/** The line `tauri-utils` puts before and after what the plugin writes into the Android manifest. */
const PLUGIN_BLOCK = "<!-- DEEP LINK PLUGIN. AUTO-GENERATED. DO NOT REMOVE. -->"

/** The pages Android hands over; iPhone takes its list from the gateway. */
const PATH_PREFIXES = ["/chat/", "/apps/", "/todos/"]
const HOST = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/

const PLIST_HEAD = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
`
/** The committed file. */
export const NO_ENTITLEMENTS = `${PLIST_HEAD}<dict/>
</plist>
`

/**
 * A bare host name, lower-cased. Anything that says more than a host is refused rather than trimmed.
 * @param {string} given
 */
export function readHost(given) {
  const host = given.toLowerCase()
  const refuse = (/** @type {string} */ why) => new Error(`${JSON.stringify(given)} ${why}: give the host name alone, like gateway.example.com`)
  if (host.includes("://")) throw refuse("has a scheme")
  if (host.includes("*")) throw refuse("has a wildcard")
  if (/[/?#]/.test(host)) throw refuse("has a path")
  if (host.includes(":")) throw refuse("has a port")
  if (host.length > 253 || !HOST.test(host)) throw refuse("is not a host name")
  return host
}

/** The plugin's `mobile` list. It repeats the app's own scheme because a platform config replaces arrays. */
function deepLinkConfig(/** @type {Record<string, unknown>[]} */ links) {
  const mobile = [{ scheme: ["hundredfold"], appLink: false }, ...links]
  return `${JSON.stringify({ plugins: { "deep-link": { mobile } } }, null, 2)}\n`
}

/** The entitlements as the plugin's plist writer prints them: no final newline. */
function entitlements(/** @type {string[]} */ domains) {
  const strings = domains.map((domain) => `\t\t<string>applinks:${domain}</string>\n`).join("")
  return `${PLIST_HEAD}<dict>
\t<key>com.apple.developer.associated-domains</key>
\t<array>
${strings}\t</array>
</dict>
</plist>`
}

/**
 * Takes the plugin's block out of the tracked manifest, where a build left the hosts it was given. The next build
 * writes it again.
 */
async function cleanManifest(/** @type {string} */ path) {
  const manifest = await readFile(path, "utf8").catch((/** @type {NodeJS.ErrnoException} */ error) => {
    if (error.code === "ENOENT") return undefined
    throw error
  })
  if (manifest === undefined) return
  let inside = false
  const kept = manifest.split("\n").filter((line) => {
    if (!line.includes(PLUGIN_BLOCK)) return !inside
    inside = !inside
    return false
  })
  // An unpaired marker would take the rest of the file with it: leave such a file as it is.
  if (!inside) await writeFile(path, kept.join("\n"))
}

/**
 * Writes the files for `hosts` under the shell package at `root`, or takes them away when there are none.
 * Every host is checked before anything is written.
 * @param {string} root
 * @param {string[]} given
 */
export async function setLinks(root, given) {
  const hosts = [...new Set(given.map(readHost))]
  const file = (/** @type {string} */ name) => resolve(root, name)
  if (hosts.length === 0) {
    await Promise.all([rm(file(IOS_CONFIG), { force: true }), rm(file(ANDROID_CONFIG), { force: true })])
    await writeFile(file(ENTITLEMENTS), NO_ENTITLEMENTS)
    await cleanManifest(file(MANIFEST))
    return hosts
  }
  // A development-signed app fetches the association file itself, which is the only way to a private host.
  const iosHosts = hosts.map((host) => `${host}?mode=developer`)
  await writeFile(file(IOS_CONFIG), deepLinkConfig(iosHosts.map((host) => ({ scheme: ["https"], host, appLink: true }))))
  await writeFile(file(ANDROID_CONFIG), deepLinkConfig(hosts.map((host) => ({ scheme: ["https"], host, pathPrefix: PATH_PREFIXES, appLink: true }))))
  await writeFile(file(ENTITLEMENTS), entitlements(iosHosts))
  return hosts
}

async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
  // `pnpm links:set -- <host>` hands the separator on.
  const hosts = await setLinks(root, process.argv.slice(2).filter((argument) => argument !== "--"))
  console.log(hosts.length === 0
    ? "App links removed: the next build opens no https links."
    : `The next iPhone or Android build opens links for ${hosts.join(", ")}.\nDo not commit ${ENTITLEMENTS}, nor ${MANIFEST} after an Android build: they name these hosts.\nRun links:set with no host to put them back.`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main().catch((/** @type {unknown} */ error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
