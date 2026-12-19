# Work page concepts

Three static concepts for the Work page in `../spec.md`: each machine's CPU over time, and the heavy work running and
waiting on it. Mock-ups in the Hero design, not product code; nothing under `docs/design/` is edited (the Hero modules,
sample data, icons, stylesheet and fonts are imported or copied from there, as in `../../012-decision-prompts/concepts`).
Sample data is invented: hosts `atlas-1` and `atlas-2` (enforced) and `remote-pool` (cooperative).

```
cd specs/021-work-grants/concepts
npm install            # playwright-core, only for check.mjs
node build.mjs         # writes site/<concept>/<screen>.html
node serve.mjs 8830    # http://127.0.0.1:8830/ ; add ?theme=dark to any page
node check.mjs         # screenshots everything in light and dark into shots/, writes shots/report.txt
```

Each concept shows the same six screens: busy afternoon (two enforced hosts, one cooperative, 5 running, 7 waiting), quiet
(one host asleep), and one grant opened, each at desktop (1440x900) and phone (390x844) width. `settings/` is the Work section
of Settings, shared by all three: off, on with a backend per machine, and a machine needing a one-off setup command.
Cooperative hosts are never drawn like measured ones: a hatched "not measured" band, a dashed "asked, not used" shape, and the
word Cooperative. Asleep is a hatched gap in the line, never zero. State is an icon and a word as well as a style.

## A · Hosts first (`a/`)
One panel per machine: CPU line, a "waiting for CPU" strip, the grants as bars on the same axis (dotted while waiting, solid
while running), then that machine's queue. A grant opens in a docked panel.
**Strengths:** the plainest answer to "how busy is this machine, and was it earlier"; a cooperative panel simply looks different.
**Weaknesses:** three tall panels (the third is below the fold on a laptop, a fourth host makes it longer); nothing relates machines to each other or to the model allowance.

## B · One Capacity page (`b/`)
Auto-Dispatch and Work become one page. Allowance and machines are two halves at the top, one 24 h timeline shows what started when
(allowance, board walk, each machine), and lists below open a grant in place. `b/moved-desktop` shows where each part of today's
Auto-Dispatch page goes; with grants off the page is Auto-Dispatch under a new name, and the old address redirects.
**Strengths:** both limits in one view and one clock; removes a page rather than adding one. **Weaknesses:** the largest change
to a page people use, and the densest picture; at 24 h the last hour is 4% of the axis.

## C · Schedule first (`c/`)
A lane chart: each machine a lane as tall as its CPUs, grants stacked as blocks by CPUs held, the CPU line over them (above the
set-aside line is work nobody asked for), a now line, and the queue to its right as an order with no time promised. A grant opens in a popover.
**Strengths:** you see how full a machine is by looking; heavy work outside grants is visible. **Weaknesses:** most to learn
(blocks, line, two scales); small machines are thin lanes; the right-hand zone must keep saying it is an order, not a time.

## Recommendation
**A**, with C's "free CPUs" and queue-order cue borrowed for the host panel later. It answers the three questions at a glance with
the least to learn, ships on its own without touching Auto-Dispatch, and keeps cooperative hosts honest. Choose B only if folding
Auto-Dispatch is wanted anyway; choose C if the operator wants the schedule feel and accepts the learning cost.

`check.mjs` result: 44 renders, no contrast, overflow, clipping, console-error or phone 44px failures, no raw colours (the
Impeccable detector was not run).
