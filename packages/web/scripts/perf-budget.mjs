import { readFile, readdir } from "node:fs/promises"
import { gzipSync } from "node:zlib"
import path from "node:path"
import { fileURLToPath } from "node:url"

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const assetsDir = path.join(packageRoot, "out", "assets")
const budgets = JSON.parse(await readFile(path.join(packageRoot, "perf-budgets.json"), "utf8"))
const assetNames = await readdir(assetsDir)
const failures = []
const forbiddenNativeDependencyMarkers = [
  ["@tauri", "-apps/"].join(""),
  ["@capac", "itor/"].join(""),
  ["window", ".Capacitor"].join(""),
  ["capac", "itor://"].join(""),
]

function matchAsset(pattern) {
  const [prefix, suffix] = pattern.split("*")
  const matches = assetNames.filter((name) => name.startsWith(prefix) && name.endsWith(suffix))
  if (matches.length !== 1) {
    failures.push(`${pattern}: expected one emitted asset, found ${matches.length}`)
    return null
  }
  return matches[0]
}

console.log("Web performance budgets")
for (const [name, budget] of Object.entries(budgets.chunks)) {
  const assetName = matchAsset(budget.pattern)
  if (!assetName) continue
  const source = await readFile(path.join(assetsDir, assetName))
  const compressedBytes = gzipSync(source).byteLength
  console.log(
    `${name.padEnd(14)} ${String(compressedBytes).padStart(7)} B gzip` +
      `  (baseline ${budget.baselineGzipBytes} B, budget ${budget.budgetGzipBytes} B)`,
  )
  if (compressedBytes > budget.budgetGzipBytes) {
    failures.push(`${name}: ${compressedBytes} B gzip exceeds ${budget.budgetGzipBytes} B`)
  }
  for (const forbiddenModule of budget.forbiddenModules ?? []) {
    if (source.toString("utf8").toLowerCase().includes(forbiddenModule.toLowerCase())) {
      failures.push(`${name}: emitted chunk contains forbidden module "${forbiddenModule}"`)
    }
  }
}

let scannedJavaScriptAssets = 0
for (const assetName of assetNames.filter((name) => name.endsWith(".js"))) {
  const source = await readFile(path.join(assetsDir, assetName), "utf8")
  scannedJavaScriptAssets += 1
  for (const marker of forbiddenNativeDependencyMarkers) {
    if (source.includes(marker)) {
      failures.push(`${assetName}: production web bundle contains native dependency marker "${marker}"`)
    }
  }
}
console.log(`${"web boundary".padEnd(14)} ${String(scannedJavaScriptAssets).padStart(7)} JS assets scanned`)

const indexHtml = await readFile(path.join(packageRoot, "out", "index.html"), "utf8")
const initialAssetNames = [...indexHtml.matchAll(/(?:src|href)="\/assets\/([^"]+\.js)"/g)]
  .map((match) => match[1])
  .filter((name, index, names) => names.indexOf(name) === index)
let initialGzipBytes = 0
for (const assetName of initialAssetNames) {
  initialGzipBytes += gzipSync(await readFile(path.join(assetsDir, assetName))).byteLength
}
console.log(
  `${"initial".padEnd(14)} ${String(initialGzipBytes).padStart(7)} B gzip` +
    `  (baseline ${budgets.initialCriticalPath.baselineGzipBytes} B,` +
    ` budget ${budgets.initialCriticalPath.budgetGzipBytes} B)`,
)
if (initialGzipBytes > budgets.initialCriticalPath.budgetGzipBytes) {
  failures.push(
    `initial critical path: ${initialGzipBytes} B gzip exceeds ` +
      `${budgets.initialCriticalPath.budgetGzipBytes} B`,
  )
}

// What the app fetches at start: what index.html names and what the service worker precaches. Both lists are
// compared name by name, without content hashes, so a new start-up file fails here however small it is. None of
// those files may hold the notes editor, which loads only when a note is opened.
const serviceWorker = await readFile(path.join(packageRoot, "out", "sw.js"), "utf8")
const startupLists = {
  "index.html": [...indexHtml.matchAll(/(?:src|href)="\/([^"]+)"/g)].map((match) => match[1]),
  precache: [...serviceWorker.matchAll(/url:"([^"]+)"/g)].map((match) => match[1]),
}
const unhashed = (file) => file.replace(/^(assets\/.+?)-[\w-]{8}(\.\w+)$/, "$1$2")
/** The entries of `list` that `other` does not have, counting repeats. */
function missingFrom(list, other) {
  const left = [...other]
  return list.filter((entry) => {
    const found = left.indexOf(entry)
    if (found >= 0) left.splice(found, 1)
    return found < 0
  })
}
for (const [list, files] of Object.entries(startupLists)) {
  const named = files.map(unhashed)
  const expected = budgets.startup.files[list]
  const added = missingFrom(named, expected)
  const gone = missingFrom(expected, named)
  if (added.length > 0 || gone.length > 0) {
    failures.push(
      `start-up files (${list}): added [${added.join(", ")}], gone [${gone.join(", ")}];` +
        ` if that is meant, change startup.files in perf-budgets.json`,
    )
  }
}
const startupCode = [...new Set(Object.values(startupLists).flat())].filter((file) => /\.(js|css)$/.test(file))
for (const file of startupCode) {
  const source = await readFile(path.join(packageRoot, "out", file), "utf8")
  for (const forbiddenModule of budgets.startup.forbiddenModules) {
    if (source.toLowerCase().includes(forbiddenModule)) {
      failures.push(`${file}: start-up file contains forbidden module "${forbiddenModule}"`)
    }
  }
}
console.log(`${"start-up".padEnd(14)} ${String(startupCode.length).padStart(7)} script and style files checked`)

if (failures.length > 0) {
  console.error(`\n\u001b[31mPerformance budget failed:\n${failures.map((failure) => `- ${failure}`).join("\n")}\u001b[0m`)
  process.exitCode = 1
} else {
  console.log("\nPerformance budget passed.")
}
