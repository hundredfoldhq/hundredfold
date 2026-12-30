import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { ANDROID_CONFIG, ENTITLEMENTS, IOS_CONFIG, MANIFEST, NO_ENTITLEMENTS, readHost, setLinks } from "./scripts/app-links.mjs"

const here = import.meta.dirname
const read = (root: string, name: string) => readFileSync(join(root, name), "utf8")

interface Domain { scheme: string[]; host?: string; pathPrefix?: string[]; appLink?: boolean }
const domains = (root: string, name: string) =>
  (JSON.parse(read(root, name)) as { plugins: { "deep-link": { mobile: Domain[] } } }).plugins["deep-link"].mobile

/** `is_app_link` and `validate` of tauri-plugin-deep-link 2.6's `AssociatedDomain` (src/config.rs). */
const isWebLink = (domain: Domain) => domain.scheme.some((scheme) => scheme === "https" || scheme === "http")
const isAppLink = (domain: Domain) => domain.appLink ?? (isWebLink(domain) && domain.host !== undefined)
const isValid = (domain: Domain) =>
  !(isWebLink(domain) && domain.host === undefined) && !(isAppLink(domain) && !isWebLink(domain)) && !domain.host?.includes("://")

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "app-links-"))
  mkdirSync(join(root, dirname(ENTITLEMENTS)), { recursive: true })
  // Not the checkout's own, which holds a local host after `links:set`.
  writeFileSync(join(root, ENTITLEMENTS), NO_ENTITLEMENTS)
  mkdirSync(join(root, dirname(MANIFEST)), { recursive: true })
  writeFileSync(join(root, MANIFEST), read(here, MANIFEST))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe("links:set", () => {
  it("writes configs the deep-link plugin accepts, keeping the app's own scheme", async () => {
    await setLinks(root, ["Gateway.example.com", "other.example.net", "gateway.example.com"])
    const own = JSON.parse(read(here, "src-tauri/tauri.conf.json")) as { plugins: { "deep-link": { mobile: Domain[] } } }
    for (const [name, hosts] of [
      [IOS_CONFIG, ["gateway.example.com?mode=developer", "other.example.net?mode=developer"]],
      [ANDROID_CONFIG, ["gateway.example.com", "other.example.net"]],
    ] as const) {
      const [scheme, ...links] = domains(root, name)
      // A platform config replaces arrays, so the app's own scheme has to be there again.
      expect([scheme]).toEqual(own.plugins["deep-link"].mobile)
      expect(links.map((link) => link.host)).toEqual(hosts)
      for (const link of links) {
        expect(link.scheme).toEqual(["https"])
        expect(isAppLink(link)).toBe(true)
        expect(isValid(link)).toBe(true)
      }
      expect(links.map((link) => link.pathPrefix)).toEqual(
        hosts.map(() => (name === ANDROID_CONFIG ? ["/chat/", "/apps/", "/todos/"] : undefined)),
      )
    }
  })

  it("writes the entitlement the plugin would write for that config", async () => {
    await setLinks(root, ["gateway.example.com"])
    // build.rs: `applinks:<host>` for each app link, printed by the plist writer with no final newline.
    const expected = domains(root, IOS_CONFIG).filter(isAppLink).map((link) => `\t\t<string>applinks:${link.host}</string>`)
    const written = read(root, ENTITLEMENTS)
    expect(written).toContain(`<key>com.apple.developer.associated-domains</key>\n\t<array>\n${expected.join("\n")}\n\t</array>`)
    expect(written.endsWith("</dict>\n</plist>")).toBe(true)
  })

  it("puts everything back when run with no host", async () => {
    await setLinks(root, ["gateway.example.com"])
    await setLinks(root, [])
    expect(existsSync(join(root, IOS_CONFIG))).toBe(false)
    expect(existsSync(join(root, ANDROID_CONFIG))).toBe(false)
    expect(read(root, ENTITLEMENTS)).toBe(NO_ENTITLEMENTS)
  })

  it("writes the block the plugin would write into the Android manifest, and puts it back", async () => {
    const committed = read(root, MANIFEST)
    await setLinks(root, ["gateway.example.com", "other.example.net"])
    // As `cargo tauri android build` left it with tauri-plugin-deep-link 2.6.3, the lines it leaves blank included.
    const filter = (host: string) => [
      '            <intent-filter android:autoVerify="true" >',
      '                <action android:name="android.intent.action.VIEW" />',
      "                <!-- ChromeOS ARC++ uses a different action for deep links -->",
      '                <action android:name="org.chromium.arc.intent.action.VIEW" />',
      '                <category android:name="android.intent.category.DEFAULT" />',
      '                <category android:name="android.intent.category.BROWSABLE" />',
      '                <data android:scheme="https" />',
      `                <data android:host="${host}" />`,
      " ".repeat(16),
      " ".repeat(16),
      '                <data android:pathPrefix="/chat/" />',
      '                <data android:pathPrefix="/apps/" />',
      '                <data android:pathPrefix="/todos/" />',
      " ".repeat(16),
      "            </intent-filter>\n",
    ].join("\n")
    const end = "            <!-- DEEP LINK PLUGIN. AUTO-GENERATED. DO NOT REMOVE. -->\n        </activity>"
    expect(read(root, MANIFEST)).toBe(committed.replace(end, `${filter("gateway.example.com")}${filter("other.example.net")}${end}`))
    await setLinks(root, ["gateway.example.com"])
    expect(read(root, MANIFEST)).toBe(committed.replace(end, `${filter("gateway.example.com")}${end}`))
    await setLinks(root, [])
    expect(read(root, MANIFEST)).toBe(committed)
  })

  it("commits the block for the app's own scheme, which a build may not write again", () => {
    const [, block] = read(here, MANIFEST).split("<!-- DEEP LINK PLUGIN. AUTO-GENERATED. DO NOT REMOVE. -->")
    expect(block).toContain('<data android:scheme="hundredfold" />')
    expect(block).not.toContain("android:host")
  })

  it("changes nothing when the manifest has no block to write into", async () => {
    writeFileSync(join(root, MANIFEST), "<manifest />")
    await expect(setLinks(root, ["gateway.example.com"])).rejects.toThrow("restore it from git")
    expect(read(root, MANIFEST)).toBe("<manifest />")
    expect(existsSync(join(root, ANDROID_CONFIG))).toBe(false)
    expect(read(root, ENTITLEMENTS)).toBe(NO_ENTITLEMENTS)
  })

  it("restores to the committed entitlements, which also keeps a local host from being committed", () => {
    expect(read(here, ENTITLEMENTS)).toBe(NO_ENTITLEMENTS)
  })

  it("commits the URL type the plugin writes for the app's scheme, so a build does not change Info.plist", () => {
    expect(read(here, "src-tauri/gen/apple/hundredfold-shell_iOS/Info.plist")).toContain(
      "<key>CFBundleURLTypes</key>\n\t<array>\n\t\t<dict>\n\t\t\t<key>CFBundleURLSchemes</key>\n\t\t\t<array>\n" +
        "\t\t\t\t<string>hundredfold</string>\n\t\t\t</array>\n\t\t\t<key>CFBundleURLName</key>\n\t\t\t<string>$(PRODUCT_BUNDLE_IDENTIFIER).hundredfold</string>",
    )
    expect(read(here, "src-tauri/gen/apple/project.yml")).toContain(
      "CFBundleURLTypes:\n          - CFBundleURLSchemes: [hundredfold]\n            CFBundleURLName: $(PRODUCT_BUNDLE_IDENTIFIER).hundredfold\n",
    )
  })

  it("has no phone command that names the base config, which would drop the hosts again", () => {
    const { scripts } = JSON.parse(read(here, "package.json")) as { scripts: Record<string, string> }
    for (const name of ["ios:init", "android:init"]) expect(scripts[name]).not.toContain("--config")
    for (const doc of ["README.md", "../../docs/desktop-and-mobile.md"]) {
      expect(read(here, doc)).not.toMatch(/cargo tauri (ios|android) .*--config/)
    }
  })

  it.each([
    ["https://gateway.example.com", "scheme"],
    ["gateway.example.com:8443", "port"],
    ["gateway.example.com/chat", "path"],
    ["*.example.com", "wildcard"],
    ["", "not a host name"],
    ["gate way.example.com", "not a host name"],
    ["gateway.example.com.", "not a host name"],
    ["-gateway.example.com", "not a host name"],
  ])("refuses %j and writes nothing", async (given, why) => {
    expect(() => readHost(given)).toThrow(why)
    await expect(setLinks(root, ["gateway.example.com", given])).rejects.toThrow(why)
    expect(existsSync(join(root, IOS_CONFIG))).toBe(false)
    expect(read(root, ENTITLEMENTS)).toBe(NO_ENTITLEMENTS)
  })

  it("exits with the reason and no stack when run on a bad host", () => {
    expect(() => execFileSync(process.execPath, [resolve(here, "scripts/app-links.mjs"), "https://x.example"], { stdio: "pipe" }))
      .toThrow(/has a scheme/)
  })
})
