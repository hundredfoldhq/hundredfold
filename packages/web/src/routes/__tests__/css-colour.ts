/**
 * Just enough CSS colour to check contrast from the stylesheets themselves: oklch(), #hex, rgb()/rgba(), the
 * named colours the theme uses, var() and color-mix() (oklab, oklch and srgb, premultiplied as the spec says).
 * Colours are carried as OKLab plus alpha; contrast composites over an opaque ground in sRGB.
 */

export type Colour = { L: number; a: number; b: number; alpha: number }
export type Tokens = Map<string, string>

const NAMED: Record<string, string> = { white: "#ffffff", black: "#000000", transparent: "rgba(0,0,0,0)" }

function linearToSrgb(x: number): number {
  const v = Math.min(1, Math.max(0, x))
  return v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055
}
function srgbToLinear(x: number): number {
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4)
}

function oklabToLinearRgb({ L, a, b }: Colour): [number, number, number] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
}
function linearRgbToOklab(r: number, g: number, b: number, alpha: number): Colour {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    alpha,
  }
}

export function toSrgb(colour: Colour): [number, number, number] {
  return oklabToLinearRgb(colour).map(linearToSrgb) as [number, number, number]
}
function fromSrgb(r: number, g: number, b: number, alpha: number): Colour {
  return linearRgbToOklab(srgbToLinear(r), srgbToLinear(g), srgbToLinear(b), alpha)
}

/** Splits a function's arguments on top-level commas. */
function args(inner: string): string[] {
  const out: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === "(") depth++
    else if (inner[i] === ")") depth--
    else if (inner[i] === "," && depth === 0) {
      out.push(inner.slice(start, i).trim())
      start = i + 1
    }
  }
  out.push(inner.slice(start).trim())
  return out
}

function number(value: string, percentOf = 1): number {
  return value.endsWith("%") ? (Number(value.slice(0, -1)) / 100) * percentOf : Number(value)
}

/** The colour a value resolves to against `tokens`. Throws on anything it does not understand, so a test
 *  cannot pass by skipping a value. */
export function resolve(value: string, tokens: Tokens, seen: string[] = []): Colour {
  const v = value.trim()
  if (NAMED[v]) return resolve(NAMED[v], tokens, seen)
  const fn = v.match(/^([a-z-]+)\(([\s\S]*)\)$/)
  if (v.startsWith("#")) {
    const hex = v.slice(1)
    const full = hex.length <= 4 ? [...hex].map((c) => c + c).join("") : hex
    const [r, g, b, a = 255] = full.match(/../g)!.map((pair) => parseInt(pair, 16))
    return fromSrgb(r / 255, g / 255, b / 255, a / 255)
  }
  if (!fn) throw new Error(`cannot resolve colour "${v}"`)
  const [, name, inner] = fn
  if (name === "var") {
    const [ref, fallback] = args(inner)
    if (seen.includes(ref)) throw new Error(`cycle through ${ref}`)
    const next = tokens.get(ref) ?? fallback
    if (next === undefined) throw new Error(`${ref} is not defined`)
    return resolve(next, tokens, [...seen, ref])
  }
  if (name === "oklch") {
    const [L, C, H, alpha = "1"] = inner.replace("/", " ").split(/\s+/).filter(Boolean)
    const h = (Number(H) * Math.PI) / 180
    const c = Number(C)
    return { L: number(L), a: c * Math.cos(h), b: c * Math.sin(h), alpha: number(alpha) }
  }
  if (name === "rgb" || name === "rgba") {
    const parts = inner.includes(",") ? args(inner) : inner.replace("/", " ").split(/\s+/).filter(Boolean)
    const [r, g, b] = parts.slice(0, 3).map((p) => number(p, 255) / 255)
    return fromSrgb(r, g, b, parts[3] === undefined ? 1 : number(parts[3]))
  }
  if (name === "color-mix") {
    const [space, first, second] = args(inner)
    const part = (text: string) => {
      const m = text.match(/^(.*?)(?:\s+(\d+(?:\.\d+)?)%)?$/)!
      return { colour: resolve(m[1], tokens, seen), pct: m[2] === undefined ? undefined : Number(m[2]) / 100 }
    }
    const one = part(first)
    const two = part(second)
    let p1 = one.pct ?? (two.pct === undefined ? 0.5 : 1 - two.pct)
    let p2 = two.pct ?? 1 - p1
    const sum = p1 + p2
    const scale = sum < 1 ? sum : 1
    p1 /= sum
    p2 /= sum
    const srgb = /srgb/.test(space)
    const coords = (c: Colour) => (srgb ? toSrgb(c) : [c.L, c.a, c.b])
    const [x1, x2] = [coords(one.colour), coords(two.colour)]
    const alpha = one.colour.alpha * p1 + two.colour.alpha * p2
    const mixed = x1.map((_, i) =>
      alpha === 0 ? 0 : (x1[i] * one.colour.alpha * p1 + x2[i] * two.colour.alpha * p2) / alpha,
    )
    const out = srgb ? fromSrgb(mixed[0], mixed[1], mixed[2], alpha) : { L: mixed[0], a: mixed[1], b: mixed[2], alpha }
    return { ...out, alpha: out.alpha * scale }
  }
  throw new Error(`cannot resolve colour function ${name}()`)
}

/** `top` over the opaque `ground`, in sRGB. */
export function over(top: Colour, ground: Colour): [number, number, number] {
  const t = toSrgb(top)
  const g = toSrgb(ground)
  return t.map((c, i) => c * top.alpha + g[i] * (1 - top.alpha)) as [number, number, number]
}

function luminance([r, g, b]: [number, number, number]): number {
  const [R, G, B] = [r, g, b].map(srgbToLinear)
  return 0.2126 * R + 0.7152 * G + 0.0722 * B
}

/** WCAG contrast of `text` over `ground` (the ground composited over the canvas when it is translucent). */
export function contrast(text: Colour, ground: Colour, canvas: Colour): number {
  const base = ground.alpha < 1 ? over(ground, canvas) : toSrgb(ground)
  const groundColour = fromSrgb(base[0], base[1], base[2], 1)
  const a = luminance(over(text, groundColour))
  const b = luminance(base)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

export function hex(colour: Colour): string {
  return "#" + toSrgb(colour).map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, "0")).join("").toUpperCase()
}
