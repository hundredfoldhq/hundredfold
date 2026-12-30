import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

// A release build of the Android app is minified. A method that only Rust calls, by
// name over JNI, has no caller R8 can see, so without a keep rule it is renamed or
// removed and the call fails at run time. Debug builds are not minified and hide it.

const root = fileURLToPath(new URL("./src-tauri/", import.meta.url))
const read = (path: string) => readFileSync(join(root, path), "utf8")
// Literals are matched first, so a `"audio/*"` does not open a comment.
const uncommented = (source: string) =>
  source.replace(/("(?:\\[\s\S]|[^"\\])*"|'(?:\\.|[^'\\\n])')|\/\*[\s\S]*?\*\/|\/\/.*/g, "$1")

const bridgeClass = "run.hundredfold.shell.voice.VoiceBridge"
const rust = uncommented(read("src/android.rs"))
const kotlin = uncommented(
  read(`gen/android/app/src/main/java/${bridgeClass.replaceAll(".", "/")}.kt`),
)
const rules = read("gen/android/app/proguard-rules.pro").replace(/#.*$/gm, "")

/** `name(signature)` of every bridge method `android.rs` asks the JVM for. */
function calledFromRust(): string[] {
  const calls: string[] = []
  let passThrough = 0
  // `call` is the helper; `call_method` is the JNI lookup it and the array calls use.
  for (const match of rust.matchAll(/(?:\.|::)\s*call\b|\bcall_method\b/g)) {
    const jni = match[0] === "call_method"
    const rest = rust.slice(match.index + match[0].length)
    const open = (jni ? /^\s*\(\s*&bridge\.object\s*,\s*/ : /^\s*\(\s*/).exec(rest)
    const args = open ? rest.slice(open[0].length) : ""
    // The helper's own lookup passes its arguments through.
    if (jni && /^name\s*,\s*signature\b/.test(args)) {
      passThrough += 1
      continue
    }
    const literal = /^"(\w+)"\s*,\s*"([^"]+)"/.exec(args)
    // A call this cannot read is a method it cannot check: teach it the new shape.
    if (!literal) throw new Error(`unreadable JNI call in android.rs: ${match[0]}${rest.slice(0, 80)}`)
    calls.push(`${literal[1]}${literal[2]}`)
  }
  // A second pass-through would be a second helper whose callers go unread.
  expect(passThrough).toBe(1)
  return [...new Set(calls)].sort()
}

/** The text directly inside a file's one top-level class: no method bodies, no companion. */
function members(source: string): string {
  let depth = 0
  return [...source]
    .filter((char) => {
      if (char === "}") depth -= 1
      const direct = depth === 1
      if (char === "{") depth += 1
      return direct
    })
    .join("")
}

/** `name(signature)` of every public `Unit` method of the bridge class itself. */
function declaredByBridge(): string[] {
  const jni: Record<string, string> = { Boolean: "Z", Int: "I", Float: "F", ByteArray: "[B" }
  const plain = members(kotlin.replace(/@\w+(\([^()]*\))?/g, ""))
  return [...plain.matchAll(/^\s*fun (\w+)\(([^)]*)\)\s*\{/gm)].map(([, name, params]) => {
    const types = params
      .split(",")
      .filter((param) => param.trim())
      .map((param) => jni[param.split(":")[1].trim()] ?? "?")
    return `${name}(${types.join("")})V`
  })
}

// The browser hand-off makes one call, so it is read on its own.
const handOffClass = "run.hundredfold.shell.BrowserHandOff"
const handOffRust = uncommented(read("src/android_browser.rs"))
const handOffKotlin = uncommented(
  read(`gen/android/app/src/main/java/${handOffClass.replaceAll(".", "/")}.kt`),
)

/** Classes whose every public method `proguard-rules.pro` keeps under its own name. */
const keptWhole = [...rules.matchAll(/-keep\s+class\s+([\w.]+)\s*\{\s*public\s+<methods>;\s*\}/g)].map(
  (match) => match[1],
)

describe("Android release build", () => {
  it("keeps the class Rust calls by name", () => {
    expect(keptWhole).toContain(bridgeClass)
  })

  it("has every method Rust calls as a public method of that class", () => {
    const called = calledFromRust()
    expect(called).toContain("start(Z)V")
    expect(called).toContain("play(I[B)V")
    expect(declaredByBridge()).toEqual(expect.arrayContaining(called))
  })

  it("keeps the browser hand-off, and the one method Rust calls on it", () => {
    expect(keptWhole).toContain(handOffClass)
    expect(handOffRust.match(/\bcall_method\b/g)).toHaveLength(1)
    expect(handOffRust).toMatch(
      /\bcall_method\s*\(\s*hand_off\.object\.as_obj\(\)\s*,\s*"open"\s*,\s*"\(Ljava\/lang\/String;\)Z"/,
    )
    expect(members(handOffKotlin)).toMatch(/^\s*fun open\(url: String\): Boolean\b/m)
  })

  it("reaches Kotlin by name only in ways read above", () => {
    const sources = readdirSync(join(root, "src"), { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".rs"))
      .map((file) => [file, uncommented(read(join("src", file)))])
    const using = (pattern: RegExp) =>
      sources.filter(([, text]) => pattern.test(text)).map(([file]) => file).sort()
    // Other JNI ways to find, build or call a Java class. Nothing here reads them.
    const unread =
      /\b(call_(static|nonvirtual)_method(_unchecked)?|call_method_unchecked|get(_static)?_method_id|new_object(_unchecked)?|find_class|load_class|from_reflected_method)\b/
    expect(using(unread)).toEqual([])
    expect(using(/\bcall_method\b/)).toEqual(["android.rs", "android_browser.rs"])
  })
})
