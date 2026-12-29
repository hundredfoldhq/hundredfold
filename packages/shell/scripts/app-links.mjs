/**
 * `links:set <host>...`: makes the next iPhone or Android build take that gateway's `https` links
 * (specs/023-app-links/design.md). With no host it puts the tree back.
 *
 * It writes the two git-ignored platform configs the Tauri CLI merges by itself, the iPhone entitlement and the Android
 * manifest's links. The deep-link plugin writes the last two while it builds, which is not enough: Xcode fails a build
 * whose entitlements change under it, and the manifest is not always written again (`writeManifest`). So both are
 * written here, beforehand, byte for byte as the plugin would.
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

/** One entry of the plugin's list as its `build.rs` prints it, a line left blank for each part it has none of. */
function intentFilter(/** @type {{ scheme: string, host?: string, pathPrefix?: string[] }} */ { scheme, host, pathPrefix = [] }) {
  return `<intent-filter ${host ? 'android:autoVerify="true" ' : ""}>
    <action android:name="android.intent.action.VIEW" />
    <!-- ChromeOS ARC++ uses a different action for deep links -->
    <action android:name="org.chromium.arc.intent.action.VIEW" />
    <category android:name="android.intent.category.DEFAULT" />
    <category android:name="android.intent.category.BROWSABLE" />
    <data android:scheme="${scheme}" />
    ${host ? `<data android:host="${host}" />` : ""}
    ${""}
    ${""}
    ${pathPrefix.map((prefix) => `<data android:pathPrefix="${prefix}" />`).join("\n    ")}
    ${""}
</intent-filter>`
}

/**
 * Writes the plugin's block of the Android manifest for `hosts`. The plugin writes it while it builds, but only when
 * its config has changed since it last did: a manifest put back in between, by git or by this script, would stay as
 * it is and the app would open no links at all. So the committed file holds the block for no host, and this one is
 * the plugin's, byte for byte.
 */
async function writeManifest(/** @type {string} */ path, /** @type {string[]} */ hosts) {
  const manifest = await readFile(path, "utf8")
  const [before, , after, ...more] = manifest.split(PLUGIN_BLOCK)
  if (after === undefined || more.length > 0) throw new Error(`${path} does not hold the deep-link plugin's block: restore it from git first`)
  const filters = [intentFilter({ scheme: "hundredfold" }), ...hosts.map((host) => intentFilter({ scheme: "https", host, pathPrefix: PATH_PREFIXES }))]
  const lines = filters.join("\n").split("\n").map((line) => `            ${line}\n`).join("")
  await writeFile(path, `${before}${PLUGIN_BLOCK}\n${lines}            ${PLUGIN_BLOCK}${after}`)
}

/**
 * Writes the files for `hosts` under the shell package at `root`, or takes them away when there are none.
 * Every host is checked, and the manifest written, before anything else: a manifest it cannot write leaves the rest alone.
 * @param {string} root
 * @param {string[]} given
 */
export async function setLinks(root, given) {
  const hosts = [...new Set(given.map(readHost))]
  const file = (/** @type {string} */ name) => resolve(root, name)
  await writeManifest(file(MANIFEST), hosts)
  if (hosts.length === 0) {
    await Promise.all([rm(file(IOS_CONFIG), { force: true }), rm(file(ANDROID_CONFIG), { force: true })])
    await writeFile(file(ENTITLEMENTS), NO_ENTITLEMENTS)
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
    : `The next iPhone or Android build opens links for ${hosts.join(", ")}.\nDo not commit ${ENTITLEMENTS}, nor ${MANIFEST}: they name these hosts.\nRun links:set with no host to put them back.`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main().catch((/** @type {unknown} */ error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
