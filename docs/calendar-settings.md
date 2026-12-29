# Calendar settings

Set your working hours, how work is cut up and spaced out, and the rules the scheduler follows.

Yours are in **Settings > Calendar**. A board member's are in **Calendar settings**, in their account menu, and cover only their own
calendar.

## Set your working hours

Under **Working time**, choose your **Time zone** and edit your schedules. A schedule is a set of hours that work may use. You start with
two:

| Schedule | Hours |
|---|---|
| **Work hours**, the default | Monday to Friday, 09:00 to 17:30 |
| **Any time** | Every day, 07:00 to 22:00 |

Press **Add schedule** for another, such as "Evenings". A Todo uses the default unless you choose another under **Hours** on the Todo. To
change a single day, see [Change one day](calendar-time-off.md#change-one-day).

## Set how work is planned

These are under **Planning**. The key is the setting's name in [your calendar file](#edit-your-calendar-file).

| Setting | What it does | Key | Default |
|---|---|---|---|
| **Default estimate** | Length of a Todo with no estimate | `defaultEstimateMin` | 30 minutes |
| **Default minimum chunk** | The shortest piece work is cut into | `defaultMinChunkMin` | 30 minutes |
| **Buffer before meetings** | Time kept free before a meeting | `bufferBeforeMeetingMin` | none |
| **Buffer after meetings** | Time kept free after a meeting | `bufferAfterMeetingMin` | 10 minutes |
| **Buffer between blocks** | Time kept free between work blocks | `bufferBetweenBlocksMin` | none |
| **Break after**, **Break length** | A break after this much work | `breakAfterMin`, `breakMin` | no breaks |
| **Freeze window** | The scheduler leaves blocks that start this soon | `freezeWindowMin` | 1 hour |
| **Plan ahead** | How far ahead work is placed | `horizonDays` | 14 days |
| **Warn on soft deadlines** | Working days before a deadline to call it at risk | `warnMarginDays.soft` | 1 day |
| **Warn on hard deadlines** | The same for a hard deadline | `warnMarginDays.hard` | 2 days |
| **Mark a day as full** | How full a day may get before it is marked | `dayLoadWarnPercent` | 85% |
| **Repeats that may pile up** | The stack limit of a new must-do repeat | `stackLimit` | 5 |
| **Schedule new personal Todos** | Plan every new Todo on your personal board | `autoScheduleNewPersonalTodos` | off |

The switches and limits for AI runs are described in [The scheduler](calendar-scheduler.md), and the notices in
[Calendar notifications](calendar-notifications.md).

## Write your own rules

Under **Config file**, below the second `---`, write rules in your own words:

```markdown
- Nothing before 10:00 on Mondays.
- Deep work in the morning; admin after 15:00.
- Keep Friday afternoons light.
```

A rule may name a board or a project ("Website work before 11:00"): each run is told both for every Todo you may read.

The scheduler reads them on each run and treats them as guidance. Placement does not read them, so a new block may break a rule until
the next run. For hours that must stay free, change your schedule or [block the time](calendar-time-off.md).

The file starts with an example inside `<!--` and `-->`. Text between those marks is ignored, so write your rules after them.

## Edit your calendar file

The planning settings and your rules are kept in one file, which you can edit on the page or on the gateway's host:

| Calendar | File in the instance home |
|---|---|
| The operator's | `calendar/operator.md` |
| Another account's | `calendar/user-<account id>.md` |

```yaml
---
defaultEstimateMin: 45
bufferAfterMeetingMin: 15
breakAfterMin: 120
breakMin: 15
warnMarginDays:
  soft: 2
  hard: 3
runs:
  enabled: true
  hourly: false
---
```

A setting you leave out keeps its default. You don't need to restart anything.

If the file has a mistake, the page marks the line and scheduler runs are **On hold** until you fix it. Your calendar keeps working on
the last good settings. The page won't save a file with a mistake.

## Settings for the whole instance

These go in `config.yaml` and apply to everyone:

| Key | What it does | Default |
|---|---|---|
| `calendar.enabled` | `false` takes the calendar out of the app | `true` |
| `calendar.timeZone` | The time zone a new calendar starts with | the host's |
| `calendar.google.clientId`, `calendar.google.clientSecret` | [Google access](calendar-google.md#set-up-google-access) | not set |
| `calendar.maxRunsPerUserPerDay`, `calendar.runs` | [Limits on AI runs](calendar-scheduler.md#what-it-costs) | see that page |

## Which account is the operator

If you sign in with an owner account, you could end up with two calendars: the operator's, and one under your own name. **Which account
is the operator?** in **Settings > Calendar** says that you are the operator, and the two become one.

With one owner account this happens by itself. With several, each owner sees the operator's calendar and personal board until somebody
confirms:

1. Sign in with your own account and choose it.
2. Press **Confirm this is my account…**.
3. Read the list of what closes to the other owners, then press **Confirm: this is my account**.

The operator's calendar, Google events and personal board are then yours alone. Every other owner has a calendar and a personal board of
their own.

If nobody can get in, run `hundredfold operator-account recover` on the gateway's host.

### Bring over

If the calendar under your own name still has things you typed, it stays on beside the operator's. Press **Bring over…** in the same section to
move them. You see exactly what will move before anything does.

- Blocked time, days off, repeating Todos, hand-placed blocks, hours you changed and your Google connection move across.
- Titles and notes you typed become [private words](calendar-privacy.md#private-words): you read them, and everyone else reads
  **Busy**.
- Reasons you typed for hand-placed blocks are not kept.

## Related

- [The scheduler](calendar-scheduler.md)
- [People](people.md)
- [Configuration](configuration.md)
