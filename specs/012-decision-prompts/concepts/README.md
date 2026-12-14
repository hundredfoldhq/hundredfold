# Decision prompt concepts

Static design concepts for the decision card in `../spec.md` (a question, two to four clickable options, one
optionally recommended, an optional "Other" box; the first answer wins). They are mock-ups in the Hero design
(`docs/design/hero-theme/`), not product code. Nothing under `docs/design/` was edited: the Hero modules, the sample
data, the icons and the vendored HeroUI stylesheet and fonts are imported or copied from there.

## Build and view

```
cd specs/012-decision-prompts/concepts
npm install                  # playwright-core, only needed for check.mjs
node build.mjs               # writes site/<variant>/<screen>.html (+ site/style.css, site/index.html)
node serve.mjs 8829          # then open http://127.0.0.1:8829/ ; add ?theme=dark to any page for dark
node check.mjs               # builds, screenshots every page in light and dark, writes shots/ and shots/report.txt
IMPECCABLE_BIN=<path to a native Impeccable engine binary> node check.mjs   # adds the anti-pattern detector
```

`check.mjs` needs a Chromium (it looks in the default Playwright cache; set `CHROME=<path>` otherwise). It starts its
own static server. `IMPECCABLE_BIN` must be a native engine binary (the engine the skill launcher downloads), not the
launcher script itself; if the detector cannot run, the checker exits 2 instead of reporting zero findings. Options: a variant id (`a-rows`), `--screen=<id>`, `--theme=light|dark`, `--no-build`.

Layout: `build.mjs` (page builder), `check.mjs` (checker), `serve.mjs`, `decision/` (`sample.mjs` sample content,
`cards.mjs` the card, `screens.mjs` the nine screens, `css.mjs` the layer on top of Hero's stylesheet, `index.mjs` the
variants), `site/` (generated), `shots/<variant>/<screen>-<light|dark>.png`.

## The screens (every variant shows all of them)

| Screen | Size | Shows |
|---|---|---|
| `chat` | 1440x900 | Hero chat with the context inspector: the open card in the thread (question, context, three options, one Recommended, "Other" + Send). Composer unchanged except it is idle (no running turn, so no Queue / Send now switch or stop). |
| `chat-resolved` | 1440x900 | Inspector collapsed. A stale card that was refused ("Already answered: …, by you, at …"), a withdrawn card, and this decision answered ("Answered: …, by you, at …"), controls gone. |
| `todo-comments` | 1440x900 | Hero Todo, Comments tab: the decision as the blocker comment. Status reads "Blocked · Waiting on you" (chip and rail); the rail still holds properties only. |
| `needs-you` | 1440x900 | The operator's desk as its own tab, in the shipped Attention layout (680px list, Blocked group): the decision card inline and answerable, beside an ordinary prose blocker. |
| `member-readonly` | 1440x900 | The same Todo for a member without the grant: open, not answerable, with the reason in text. |
| `m-chat` | 390x844 | Card with options stacked full width at 44px or more, "Other" + Send. |
| `m-todo` | 390x844 | The Todo's Comments tab with the card. |
| `m-voice` | 390x844 | Voice mode: the spoken read-out (question, numbered options, the recommended one named, "or say something else"), the matched option, then "Send: option 2, …?" with Yes / No as large targets. |
| `m-voice-answered` | 390x844 | After Yes: the card in its answered state ("from voice") and the spoken "Sent". |

Everything outside the decision card is the Hero · Advanced baseline reused by import. The sample world is the
existing one (PLT-214, Kavya, the Triage chat); PLT-214 is shown Blocked and the session idle.

## The variants

| Variant | Idea | Good at | Costs |
|---|---|---|---|
| **A · Stacked rows** (`a-rows`) | Each option is a full-width row, detail under the label, a Recommended chip on the row. | Long labels and details never truncate; one markup for 448px, 900px and the phone (rows already 64px). Reads like a menu. | Tallest (about 330px open on desktop); several decisions on Needs you get long. |
| **B · Button row** (`b-buttons`) | One button per option in a row, detail as a caption; the recommended option is the primary button. | The recommended answer is unmistakable and the options read as actions. | Needs short labels: at 448px each button is about 130px wide, so a long label wraps to several lines. Stacks to one column on the phone, where it matches A. |
| **C · Compact, expands** (`c-compact`) | Collapsed: the recommended answer plus **Choose recommended** and **All 3 options**. Expanded: every option in tight rows. | Shortest; best for Needs you with many items and long comment threads; one click for the usual case. | Two clicks for any other answer, and Choose recommended is easy to hit by accident. Other options are hidden while collapsed, so the phone chat shows it expanded (FR-016). Shown expanded in chat and the Todo thread on desktop, collapsed on Needs you and m-todo; collapsed, it has no "Other" box until expanded. |

All three share the same header (who asked, when, state chip), question, context line, numbered options, "Other" box and
one-line reminder ("The first answer counts."). The state is always text plus an icon: Waiting for you / Answered /
Withdrawn, Recommended, Chosen, "Already answered", and the lock note on the member view.

## How it follows the Hero contract

Built from HeroUI's own classes (button, chip, input, alert, kbd) and Hero tokens only; the layer in `decision/css.mjs`
is layout. One tab system: Needs you is an app tab in the shared strip, and every desktop screen shows the same open-tab
set. No side-stripe bars, no nested cards (on Needs you the Todo header is the card's first row), no glass or blur, no
emoji or glyph icons (extra icons are SVG in the shared grammar), colour never alone.

## Checker output (final run, all 3 variants x 9 screens x light and dark)

```
SOURCE LINT: 0 (raw colours, .glass-*, blur in this work's own files)
IMPECCABLE FINDINGS: 0 (excluding overused-font); all rules: overused-font x54
TOTALS: 54 renders, AA contrast failures 0, page errors/failed requests 0, HSCROLL 0, VSCROLL 0,
        clipped or spilling text 0, phone targets under 44px 0, source lint 0
HARD PROBLEMS: 0
```

Desktop renders are 1440x900, phone renders 390x844 at DPR 2. `shots/report.txt` has the per-render lines. The checker
is the Hero harness checker's logic (contrast against composited backgrounds, clipped text, overflow, page errors)
plus a phone touch-target check, a spill check on the text itself (glyph rectangles against the card, panel and viewport, plus any element wider than its
box), contrast on every visible text including the aria-hidden option numbers, and a source lint (hex, rgb, hsl, oklch
and other colour functions, color-mix, named colours, `.glass-*`, blur).

## Notes on the mock-ups

- Phone Todo and chat threads open at their latest item, as chats do, through a small inline script; on `m-todo` in
  variants A and B this scrolls the title and status chip off, so the card's own state chip carries the state there (C shows the title and status, so the three variants are not
  compared like for like on that one screen).
- The shared tab set gains a Needs you tab on every desktop screen. That is a proposal: the shipped app has no such tab.
- Option numbers appear on every option so a spoken "two" matches what is on screen.
- Sample times are fixed: asked 12:04, answered 12:08 (12:06 by voice).
