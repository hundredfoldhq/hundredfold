# Work page concepts

Three static concepts for the Work page in `../spec.md`: each machine's CPU over time, and the heavy work running and
waiting on it. Mock-ups in the Hero design, not product code; nothing under `docs/design/` is edited (the Hero modules,
sample data, icons, stylesheet and fonts are imported or copied from there, as in `../../012-decision-prompts/concepts`).
Sample data is invented: hosts `atlas-1` (64 CPUs: 32 for grants at 8 each so four run at once, 12 for all agent sessions, 12 for containers, 8 kept free), `atlas-2` (16 CPUs, containers not limited) and `remote-pool` (asked, not enforced: a limit on grants at once, no CPU reading). The CPU of an enforced host is split four ways (grants, agent sessions, containers, everything else), grants running and waiting are graphed on the same time axis, and each host says "containers share N CPUs" or "containers not limited".

```
cd specs/021-work-grants/concepts
npm install            # playwright-core, only for check.mjs
node build.mjs         # writes site/<concept>/<screen>.html
node serve.mjs 8830    # http://127.0.0.1:8830/ ; add ?theme=dark to any page
node check.mjs         # screenshots everything in light and dark into shots/, writes shots/report.txt
```

Each concept shows the same six screens: busy afternoon (two enforced hosts, one asked-not-enforced, 5 running, 7 waiting), quiet
(one host asleep), and one grant opened, each at desktop (1440x900) and phone (390x844) width. `settings/` is the Work section
of Settings, shared by all three: off, on with a backend per machine, and a machine needing a one-off setup command.
A host that is only asked, not enforced, is never drawn like a measured one: a hatched "not measured" band, a dashed shape of grants running against the grants it is asked to keep to, and the
words "Asked, not enforced". Asleep is a hatched gap in the line, never zero. State is an icon and a word as well as a style.

## A · Hosts first (`a/`)
One panel per machine: CPU stacked four ways, a Running list above the Waiting list, a grants running/waiting graph, the grants as bars on the same axis (dotted while waiting, solid
while running), then that machine's queue. A grant opens in a docked panel.
**Strengths:** the plainest answer to "how busy is this machine, and was it earlier"; an asked-not-enforced panel simply looks different.
**Weaknesses:** three tall panels (the third is below the fold on a laptop, a fourth host makes it longer); nothing relates machines to each other or to the model allowance.

## B · One Capacity page (`b/`)
Auto-Dispatch and Work become one page. Allowance and machines are two halves at the top, one 24 h timeline shows what started when
(allowance, board walk, each machine), and lists below open a grant in place. `b/moved-desktop` shows where each part of today's
Auto-Dispatch page goes; with grants off the page is Auto-Dispatch under a new name, and the old address redirects.
**Strengths:** both limits in one view and one clock; removes a page rather than adding one. **Weaknesses:** the largest change
to a page people use, and the densest picture; at 24 h the last hour is 4% of the axis.

## C · Schedule first (`c/`)
A lane chart: each machine a lane as tall as its CPUs, cut into zones as tall as their shares (grants as blocks stacked by CPUs held, then agent sessions, containers, kept free, each drawn with what it uses), a now line, the queue to its right as slots in order with no time promised, and a grants running/waiting graph under the lanes. A grant opens in a popover.
**Strengths:** you see how full a machine is, and each share against its limit, by looking. **Weaknesses:** most to learn
(blocks, line, two scales); small machines are thin lanes; the right-hand zone must keep saying it is an order, not a time.

Grants graph, one line each: **A** draws it per host, under that host's CPU, on the same axis; **B** draws it as one lane of the shared 24 h timeline, beside the allowance and board walk; **C** draws it as a strip under the lanes, sharing the lanes' time axis and now line.

## Recommendation
**A**, with C's "free CPUs" and queue-order cue borrowed for the host panel later. It answers the three questions at a glance with
the least to learn, ships on its own without touching Auto-Dispatch, and keeps asked-not-enforced hosts honest. Choose B only if folding
Auto-Dispatch is wanted anyway; choose C if the operator wants the schedule feel and accepts the learning cost.

Settings also shows the longest run (60 minutes), the longest wait (25 minutes), each session's limit, the shared session limit, the container share (a machine is Ready with a "containers not limited" notice until an administrator runs the optional Docker step, which applies to every container, restarts Docker once and can be undone; its three steps are placeholders, as the exact commands are settled in the plan; image builds are not yet tested and may not be covered), and how many running sessions are not covered yet.

`check.mjs` result: 44 renders, no contrast, overflow, clipping, console-error or phone 44px failures, no raw colours (the
Impeccable detector was not run).
