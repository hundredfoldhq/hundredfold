// Are the board colours far enough apart? Every pair, for normal sight and for the two kinds of red-green colour
// blindness (Machado 2009, full strength), as OKLab distance x100. Also against white text and the accent.
// node build/hues.mjs   exits 1 when a pair is under 9, the accent under 12, or white text under 4.5:1.
import style from "../concepts/calendar-kit/style.mjs";

const clip = c => c.map(x => Math.min(1, Math.max(0, x)));
const times = (m, c) => m.map(r => r.reduce((n, k, i) => n + k * c[i], 0));
const rgb = ([L, C, H]) => {
  const a = C * Math.cos(H * Math.PI / 180), b = C * Math.sin(H * Math.PI / 180);
  const lms = times([[1, .3963377774, .2158037573], [1, -.1055613458, -.0638541728], [1, -.0894841775, -1.291485548]], [L, a, b]).map(x => x ** 3);
  return clip(times([[4.0767416621, -3.3077115913, .2309699292], [-1.2684380046, 2.6097574011, -.3413193965], [-.0041960863, -.7034186147, 1.707614701]], lms));
};
const lab = c => times([[.2104542553, .793617785, -.0040720468], [1.9779984951, -2.428592205, .4505937099], [.0259040371, .7827717662, -.808675766]],
  times([[.4122214708, .5363325363, .0514459929], [.2119034982, .6806995451, .1073969566], [.0883024619, .2817188376, .6299787005]], c).map(Math.cbrt));
const SIGHT = {
  normal: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  deutan: [[.367322, .860646, -.227968], [.280085, .672501, .047413], [-.01182, .04294, .968881]],
  protan: [[.152286, 1.052583, -.204868], [.114503, .786281, .099216], [-.003882, -.048116, 1.051998]],
};
const apart = (a, b, m) => 100 * Math.hypot(...lab(clip(times(m, a))).map((x, i) => x - lab(clip(times(m, b)))[i]));
const onWhite = c => 1.05 / (.2126 * c[0] + .7152 * c[1] + .0722 * c[2] + .05);

let bad = 0;
const say = (ok, line) => { if (!ok) bad += 1; console.log(`${ok ? "  " : "! "}${line}`); };
for (const theme of ["light", "dark"]) {
  const block = style.slice(style.indexOf(`[data-theme=${theme}]`)), css = block.slice(0, block.indexOf("}"));
  const read = re => [...css.matchAll(re)].map(m => [m[1], rgb([m[2] / 100, +m[3], +m[4]])]);
  const hues = read(/--b-(\w+):oklch\(([\d.]+)% ([\d.]+) ([\d.]+)\)/g), [[, accent]] = read(/--(accent):oklch\(([\d.]+)% ([\d.]+) ([\d.]+)\)/g);
  console.log(`${theme}: ${hues.length} board colours`);
  hues.forEach(([name, c], i) => {
    const white = onWhite(c), acc = apart(c, accent, SIGHT.normal);
    say(white >= 4.5 && acc >= 12, `${name}: white text ${white.toFixed(1)}:1, from the accent ${acc.toFixed(1)}`);
    for (const [other, d] of hues.slice(i + 1)) {
      const by = Object.entries(SIGHT).map(([s, m]) => [s, apart(c, d, m)]);
      say(by.every(([, n]) => n >= 9), `${name} and ${other}: ${by.map(([s, n]) => `${s} ${n.toFixed(1)}`).join(", ")}`);
    }
  });
}
console.log(bad ? `TOO CLOSE: ${bad}` : "far enough apart");
process.exit(bad ? 1 : 0);
