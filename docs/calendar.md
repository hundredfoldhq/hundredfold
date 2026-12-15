# Calendar and Google Calendar

The calendar plans your Todos into your week. It works around your busy time, warns you when a deadline is at risk, and
plans again when something changes. Connecting Google Calendar lets your meetings keep work out of their time, and shows
your work blocks in Google beside them.

![The calendar's week view, with work blocks, a fixed time, busy time and a deadline that will be missed](../assets/calendar-week.png)

- [Turn it on](#turn-it-on)
- [Plan your week](#plan-your-week)
- [Deadlines](#deadlines)
- [Block out time](#block-out-time)
- [The scheduler](#the-scheduler)
- [Your calendar file](#your-calendar-file)
- [Costs and limits](#costs-and-limits)
- [Google Calendar](#set-up-google-about-15-minutes-once-per-instance)
- [Board members](#board-members)
- [Privacy](#privacy)

## Turn it on

The calendar is off until the instance switch is on, in `config.yaml`:

```yaml
calendar:
  enabled: true
  timeZone: Europe/London   # optional; the host's time zone without it
```

Then open **Calendar** and press **Turn on calendar**. Each person turns on their own, and it takes the instance's time
zone at that moment, so set `timeZone` first.

A new calendar has two schedules, which say when work may be placed:

| Schedule | Hours |
|---|---|
| **Work hours** (the default) | Monday to Friday, 09:00 to 17:30 |
| **Any time** | every day, 07:00 to 22:00 |

Change them, add another schedule or choose the default in **Settings → Calendar**; a board member does it in **Calendar
settings** in their account menu. To work different hours on one day only, see [Change one day](#change-one-day).

## Plan your week

### Put a Todo on the calendar

1. Open the Todo and find **Schedule** in its properties.
2. Set an **Estimate**.
3. Press **Add to calendar**, or turn on **Auto-schedule**.

A few seconds later the Todo has one or more **work blocks** in the earliest free time that suits it. Without an
estimate it gets 30 minutes, marked **Default**, and is listed as needing one.

A Todo goes on the calendar of the person it is assigned to. With no person, it goes on the operator's.

| Field | What it does |
|---|---|
| Start date | No work is placed before it |
| Estimate | How long the Todo takes. `~` means nobody has confirmed the guess |
| Progress | Time already done. Only the rest is planned |
| Min chunk | The shortest piece the work is cut into (30 minutes by default; the last piece may be shorter). **Don't split it** keeps it in one block |
| Daily cap | The most time it gets in one day |
| Schedule | Which hours it may use |
| Deadline | Soft or hard; see [Deadlines](#deadlines) |
| Fixed time | An exact date, start and length |

When there is not room for everything, time goes first to hard deadlines at risk, then to the soonest deadline, then to
the highest priority, then to the oldest Todo. Work is planned up to 14 days ahead.

### Give a Todo a fixed time

Choose **Fixed time**, then a date, a start and a length, in steps of 5 minutes. The block stays exactly there, and other
work is planned around it. To move it, change the fixed time on the Todo.

### Change the plan by hand

On a computer, drag a block to move it, or drag its lower edge to change its length. Drag a Todo from **Unscheduled** onto
a day to place it. On a phone, tap the block and use **Move to**, or tap **Place** beside an unscheduled Todo.

A block you place or move is **pinned**: nothing moves it until you choose **Unpin**.

Select a block for the rest:

- **Why here** says why it is at that time.
- **Mark done** counts its whole length as progress. **Mark 30m done** counts part of it.
- **Pin here** keeps it where it is.
- **Open Todo** opens the Todo.

A block that has passed without being marked done does not count as progress. The work is planned again by itself.

### Catch up after a bad day

Press **Re-plan from now** (on a phone, tap a block to find it). Unfinished blocks from before now are let go, except
pinned ones and fixed times, and the work is placed again from now on. What you marked done is kept. This also asks for
a [scheduler run](#the-scheduler).

### Lighten a full day

Each day shows its planned work against its free time. From 85% it says **Near capacity**. When a day is over capacity,
**Move lowest-priority work** moves what can wait to later days, as long as it still meets its deadline.

## Deadlines

A Todo's due date is its deadline. It shows at the top of its day. Without a time of day, it means the end of that day.

Deadlines of Todos that have an estimate, a block or a fixed time are checked after every change, and every five minutes:

| State | Meaning |
|---|---|
| On track | The work fits, with time to spare |
| At risk | The work fits, but ends less than one working day before a soft deadline, or two before a hard one |
| Will miss | Some of the work does not fit before the deadline |
| Missed | The deadline has passed and the Todo is still open |

**Soft or hard.** Work for a **soft** deadline stays inside its schedule and may end late. Work for a **hard** deadline
may use buffers and any free hour before the deadline, evenings and nights included. It never goes over busy time, time
off or pinned blocks.

### When a deadline is at risk

The Todo, its blocks and the **At risk** list all say so. Select it to see how much time it needs, how much is free, and
the quick fixes that would help:

- move the deadline
- make the deadline hard
- shorten the estimate
- free a busy block, or unpin another block
- raise the priority

Each fix says where it would leave the deadline. Choosing one applies it and plans the calendar again.

![Why a deadline will be missed, and the quick fixes](../assets/calendar-at-risk.png)

For the operator's own calendar, these Todos are also under **Attention** on the Todos page, and the operator gets a
message when one becomes at risk or will miss. It goes to the channel set under `notifications` in `config.yaml`, and
`notifications.events.calendar: false` stops it.

The **At risk** list also holds work that found no time, Todos that need an estimate, and blocks that overlap something.

## Block out time

### Add busy time

Press **+**, then **Busy block**. Give it a title and a time. It can repeat every day, week or month, and have its own
buffers. No work is placed in it. Changing or deleting a repeating block changes every occurrence.

### Take days off

Press **+**, then **Time off**, and choose the first and last day. Work on those days moves elsewhere within seconds.
Pinned blocks and fixed times stay, and are listed as conflicts for you to settle. To cancel, select **Time off** at the
top of the day and delete it.

### Change one day

Open the **…** menu on a day and choose **Start later**, **Stop early**, **Block a time** or **No tasks**. It applies to
that day only and never adds hours. A second change replaces the first. **Reset to normal hours** removes it.

## The scheduler

Two things plan your calendar:

- **Placement** follows fixed rules inside the gateway, with no AI model. It runs within seconds of a change and costs
  nothing. Blocks that still fit stay where they are.
- **A scheduler run** is a short AI session. It guesses missing estimates, puts urgent work first and applies
  [your rules](#your-rules).

A run cannot break the fixed rules. It only touches auto-scheduled Todos. It never moves pinned blocks, fixed times,
blocks with work marked done, blocks that have started, or blocks starting within the next hour (unless something now
overlaps them). It never changes an estimate you confirmed. The gateway checks each change, refuses those that break a
rule and applies the rest.

### When a run starts

- **After a change**: busy time, time off, a day's hours, an auto-scheduled Todo, or something new from Google. It waits for
  two quiet minutes, so several changes make one run. Moving or pinning a block does not start one.
- **Every hour**, through the **Calendar scheduler** job on the **Cron** page. The job is switched on when the first person
  turns their calendar on.
- **After Re-plan from now**, or when you press [the round arrow](#see-how-it-stands).

If nothing has changed since the last run, no session starts and nothing is spent.

To leave your calendar out of the hourly run, put this in the settings of [your calendar file](#your-calendar-file):

```yaml
runs:
  hourly: false
```

To stop the hourly run for everyone, switch the job off. Changes still start runs either way. To stop every run, set the
[monthly limit](#costs-and-limits) to `0`. The operator then gets a message that the $0 limit is reached, up to once a
day for each person whose run is skipped. Placement carries on without runs.

### See how it stands

The **Scheduler** line above the grid says whether the scheduler is up to date, running, on hold or in trouble, when it
last ran and roughly when it runs next. It is on hold while [your calendar file](#your-calendar-file) has a problem, or the
model runs use has [no known price](#costs-and-limits), and it says which.

The round arrow runs the scheduler now. If no run starts, the line says why: there is nothing new to plan, a limit is
reached, the file has a problem, the model has no known price or a run is already going. When other calendars are using
every run allowed at once, yours starts shortly after one of them finishes.

The clock opens the calendar's history. **Scheduler runs** has each run with what set it off, what it cost, what it changed and why, what it decided
against and what was not applied. Skipped checks are listed too. A run's reasons are hidden from anyone who cannot read
everything the run was shown, and the app says so.

### See what changed

When blocks were added, moved or removed by anything but you, the line says so. **Review** lists each one with its reason.
**Mark reviewed** clears the list.

### See what others changed

**Recent changes**, beside the runs, lists what anyone but you changed on your calendar: who, when, what it was and is now,
and the reason if one was given. It covers employees, other people, the planner, the scheduler and Google Calendar.

**Undo** puts back a change an employee or another person made. If the same thing has been edited since, nothing is
touched and the list says so. A run is undone as a whole, from the run. What the planner or Google changed has no Undo.
Neither has a change to a repeating Todo, and the list says what to do instead: edit the repeating Todo, make a deleted one
again, or open a skipped Todo again on its page (**Reopen**, or set its status back to To do). It then stays open.
Closing or skipping one also cancels a dispatch scheduled on it; opening it again does not bring that back.

### Undo a run

The last applied run can be undone in one step, with **Undo** on the line or from the run itself. You first see what goes
back and what stays. Blocks and estimates go back to how they were before the run; anything changed since then is left as
it is, and listed. A run cannot be undone while another is going.

## Your calendar file

Each calendar has a file of settings and rules in the instance home. It is created when the calendar is turned on, and an
upgrade never overwrites it.

Change it in the app: the operator in **Settings → Calendar**, a board member in **Calendar settings** in their account
menu. The page shows the file twice, and both save to the same place:

- **The form** changes one setting at a time. Comments, rules and the other settings stay; spacing you laid out by hand
  may be tidied.
- **Config file** is the whole text, and the place for your rules.

If the file was changed somewhere else meanwhile, nothing is saved: the page shows what changed and lets you choose.

The file can also be edited on the gateway's host:

| Calendar | File |
|---|---|
| The operator's | `calendar/operator.md` |
| Another account's | `calendar/user-<account id>.md` |

To find an account's id, list the accounts on the gateway's host:

```sh
TOKEN=$(jq -r .token <HUNDREDFOLD_HOME>/gateway.json)
curl -s -H "Authorization: Bearer $TOKEN" http://127.0.0.1:7777/api/people | jq -r '.people[] | "\(.id)  \(.displayName)"'
```

No restart is needed: placement picks it up within five minutes, and the next run reads it.

The top, between the `---` lines, holds settings. A setting you leave out keeps its default.

| Setting | Default | Meaning |
|---|---|---|
| `employee` | `null` | The employee the run works as; `null` for none |
| `engine`, `model`, `effort` | `null` | What the run uses; `null` for the defaults |
| `defaultEstimateMin` | `30` | Minutes for a Todo with no estimate |
| `defaultMinChunkMin` | `30` | The shortest piece work is cut into |
| `bufferBeforeMeetingMin` | `0` | Minutes kept free before a meeting or busy block |
| `bufferAfterMeetingMin` | `10` | Minutes kept free after one |
| `bufferBetweenBlocksMin` | `0` | Minutes kept free between work blocks |
| `breakAfterMin`, `breakMin` | `null` | A break of `breakMin` after `breakAfterMin` of work; set both |
| `freezeWindowMin` | `60` | A run does not move a block starting this soon |
| `horizonDays` | `14` | How many days ahead work is planned |
| `warnMarginDays` | `soft: 1`, `hard: 2` | Working days before a deadline at which it counts as at risk |
| `autoScheduleNewPersonalTodos` | `false` | Auto-schedule new Todos on your personal board |
| `runs.hourly` | `true` | Take part in the hourly run |
| `dayLoadWarnPercent` | `85` | How full a day is before it is marked |

Only the operator decides which engines, models and employees these files may name; see
[Costs and limits](#costs-and-limits).

An engine, model or effort set on the **Calendar scheduler** cron job overrides every calendar file's.

### Your rules

Below the settings, write rules in your own words:

```markdown
- Nothing before 10:00 on Mondays.
- Deep work in the morning; admin after 15:00.
- Keep Friday afternoons light.
```

A run reads them as guidance. Placement does not read them, so a new block may break a rule until the next run. Pins,
fixed times, busy time and time off always win. Text inside `<!-- -->` is ignored, so write your rules outside the
example comment.

### If the file has a mistake

An unknown setting, a value out of range, or an engine, model or employee the operator has not
[allowed](#costs-and-limits) holds that calendar's runs until it is fixed. Placement keeps the last good value.

The settings page says so and shows each mistake beside its line. The form is read-only until the file is fixed. The page
does not save a file with a mistake, so one only gets there by an edit on the host, or when the operator stops allowing
something a file names. Everyone sees their own file's mistakes only.

## Costs and limits

Only runs use an AI model. The operator limits them in `config.yaml`, or the first three under **Run limits** in
**Settings → Calendar**, where everyone sees what they have used:

```yaml
calendar:
  enabled: true
  maxRunsPerUserPerDay: 30      # runs started per person per day
  runs:
    monthlyUsdPerUser: 10       # US dollars per person per month; 0 stops every run
    allowUnpricedModels: false  # true lets runs use a model whose price is not known
    concurrency: 2              # runs at once on the whole instance
    deadlineMin: 15             # a run taking longer is stopped, and changes nothing
    allowed:                    # what people's calendar files may name
      engines: [claude]
      models: [opus, sonnet]
      employees: []
```

The numbers shown are the defaults. Without `allowed`, a calendar file may name only the instance's default engine and
that engine's default model, and no employee.

- **At a limit**, runs are skipped until the next day or month in that person's time zone. The operator is told once a day.
  Placement carries on.
- **Failed runs count** towards the daily limit. Skipped ones do not.
- **A run's cost is added when it ends**, so the last run of the month can go a little over.
- **Claude runs are counted at API prices**, even when you pay by subscription.
- **A run stopped early counts** what it had spent by then, and so does one a usage limit paused. A reply cut off partway
  may not be counted, nor what a second attempt had spent if the limit stopped that one too.
- **A model with no known price holds the runs**, because the monthly limit cannot be applied to it. The **Scheduler**
  line names the model, and the operator is told once a day. Choose a model with a price, or turn on
  **Allow models without a known price** in **Settings → Calendar** (`allowUnpricedModels: true`): the monthly limit then
  does nothing for such runs, and the daily limit still applies. Runs on `opencode` report their own cost, and local `ollama/` models are free, so neither is held.
- **An employee's own budget** also stops runs that work as that employee.

Runs work on the `claude` and `opencode` engines only. If your default engine is another one, name one of these in
`calendar.runs.allowed.engines` and in each calendar file, or every run is skipped.

## Set up Google (about 15 minutes, once per instance)

Hundredfold has no shared Google app. Each instance uses its own OAuth client, which you create in your own Google
Cloud project. It costs nothing, and your instance needs no public address.

1. Open the [Google Cloud console](https://console.cloud.google.com/) and create a project.
2. In **APIs & Services → Library**, enable the **Google Calendar API**.
3. Open the OAuth consent screen (**Google Auth Platform**). Give the app a name and a support address, and choose
   **External** as the audience.
4. **Publish the app** so that its status is **In production**. Do not leave it in testing: Google ends a testing
   app's access after 7 days, and you would have to reconnect every week.
5. Under **Clients**, create a client of type **Desktop app** and copy its client ID and client secret.
6. In Hundredfold, open **Settings → Calendar**, paste both under **Google OAuth client** and press **Save client**.
   They are stored as `calendar.google.clientId` and `calendar.google.clientSecret`; the secret is never shown again.

Do not submit the app for Google's verification. It is not needed for your own use.

### Connect your account

1. Press **Connect Google**, then **Open Google**, and sign in.
2. Google warns that the app is unverified, once. This is your own app: choose **Advanced**, then continue.
3. Allow every permission asked for. Hundredfold cannot work with only some of them.
4. Your browser then lands on an address starting `http://127.0.0.1` that does not load. That is expected. Copy the
   whole address from the address bar, paste it into Hundredfold and press **Connect**.

An attempt lasts ten minutes, and only the newest one counts. **Start again** gets a new link.

An unverified app can have up to **100 users** per client.

### Board members connect their own account

The OAuth client is set up once, by the operator, and is the instance's. A board member then connects **their own**
Google account from **Calendar settings** in their account menu: the same steps as above, for their own calendar. Their
tokens, chosen calendars, events and sync state are theirs alone, and the operator's flow is unchanged.

- Google's unverified-app warning is about the instance's app, set up by its owner, and a member's page says so.
- A member sees whether the client is set up, never its ID or secret. If it is not, their page says the operator has to
  do it first.
- A member's requests are always about their own calendar. One that names anyone else's is refused, never answered for
  theirs. The address pasted back can only finish a connection the same person started.
- **New Todos go to** offers only the boards the member may write to (collaborator or owner). That is checked when a
  rule is saved and again when a Todo is made, so a role taken away since sends the Todo to their personal board. With
  no board named, a Todo made from an event goes to their personal board.
- If a member's sync fails, it shows on their own Calendar settings page. Nothing of a member's events, calendar names or
  account is sent to the operator's message channel, which is told only about the operator's own calendar.
- Deleting a member's account turns their calendar off, stops a scheduler run in progress, deletes their stored access,
  the events read from Google, their links to Todos and their scheduler settings, and stops their sync. Their access is
  withdrawn at Google as far as Google answers. Todos made from their events stay, and so does the **Hundredfold**
  calendar in their Google account: it is theirs to delete there.
- While an account is **disabled**, nothing is read from or written to Google for it and no scheduler run is made. Its
  stored access and events are kept, and syncing goes on from where it was when the account is enabled again.
  Calendar notifications stop too. Once it is enabled again the next ones are sent, and those missed meanwhile are not.
- If an account is disabled or deleted while Google is still answering, nothing from that answer is stored. A connection
  that was just being made is withdrawn at Google again.

The permissions are:

| Permission (`https://www.googleapis.com/auth/…`) | Used for |
|---|---|
| `calendar.app.created` | the calendar Hundredfold creates and writes to |
| `calendar.calendarlist.readonly` | listing your calendars so you can choose |
| `calendar.events.readonly` | reading the calendars you choose |
| `calendar.events.owned` | changing the time or title of an event you turned into a Todo |

## What is read and written

Hundredfold syncs every 15 minutes, and when you press **Sync now**.

**Reading.** For each of your calendars choose **Read** (events keep work out of their time), **Ignore** (shown, but
the time stays free for work) or **Off**. From an event Hundredfold keeps its title, time, whether it is busy and
whether you may edit it. Descriptions and guest lists are read only when an event is turned into a Todo. Only you,
and employees you have granted on your personal board, see an event's title.

**Writing.** Work blocks, fixed-time Todos and deadlines go to one calendar named **Hundredfold**, which it creates.
Every event there is private and marked as Hundredfold's. Blocks and fixed times are busy; deadlines are free.
**Hide Todo titles in Google** makes them read "Busy (Hundredfold)".

Outside that calendar, Hundredfold writes only the title and time of an event you turned into a Todo, and only when
you organise it, nobody else is invited and it is on a calendar you own. It never creates, deletes or invites anyone
to events elsewhere.

### Changes made in Google

| You change in Google | What happens |
|---|---|
| Move a work block | It stays where you put it (pinned) |
| Delete a work block | It is planned again, at another time |
| Rename a work block | Ignored |
| Move or rename a fixed-time Todo's event | The Todo's fixed time or title follows |
| Delete a fixed-time Todo's event | The fixed time is cleared, the Todo gets a comment and you are told |
| Edit or delete a deadline | Left as you have it until the deadline changes |
| Delete the Hundredfold calendar | Sync stops with an error. Disconnect and connect again |

A change made on one side only never overwrites the other side's edits. When both sides changed the same thing, the
later change wins and the other is noted in the Todo's history.

### Use one event

Select an event on the calendar:

- **Make a Todo** puts a Todo with the event's title and time on your personal board, linked to the event.
- **Unlink** stops the two following each other. Both stay.
- **Ignore** keeps the event on the calendar and frees its time for work. **Stop ignoring** takes it back.

Only what fits the event is offered. An all-day event, shown above the day's hours, can be ignored but not made a Todo. A
linked event is not ignored as well, because its Todo holds its time. To bring back an event whose whole calendar is
ignored, set that calendar to **Read** in the settings.

### Events that become Todos

Under **Events that become Todos**, choose calendars or a title match (for example `[todo]`). Matching events in the
next 14 days become Todos with a fixed time. Nothing starts them by itself.

The Todo takes the event's title, description and guest list. It goes to your personal board, which only you (and
employees you grant) can read, unless you choose another: choose one whose readers may see those. Changes
follow both ways where you may edit the event. Otherwise the Todo's time follows Google and cannot be changed in
Hundredfold. If the event is deleted or you decline it, the Todo stays open, loses its fixed time and gets a comment.

All-day events have no time of day and cannot become Todos.

## Disconnecting

**Disconnect** removes the stored access, the events read from Google and their links to Todos. The Todos stay. You
choose whether the **Hundredfold** calendar is also deleted from Google; if you keep it, its events remain there.

Connecting a **different** Google account also removes the events read from the old one and their links to Todos.
It does not withdraw the old account's access or remove the **Hundredfold** calendar there: disconnect first to do
that.

If access expires or you remove it in your Google account, the page says **Reconnect needed**; reconnect the same
account and your choices are kept.

## Board members

A board member has a calendar of their own: **Calendar** at the top of their app, or `/calendar` on the instance's
address. **Calendar settings** is in the account menu.

There they can turn it on, see their blocks and deadlines, move and pin blocks, mark work done, add busy time and time
off, change a single day, re-plan and use the quick fixes their board role allows. Their runs have their own daily and
monthly limits.

They can also [connect their own Google account](#board-members-connect-their-own-account). They cannot open anyone else's
calendar. To have their personal Todos planned without setting each one, they turn on **Schedule new personal Todos** in
**Calendar settings**.

On a Todo's page they see the same **Schedule** fields as the operator. A collaborator or owner of the board can change
them; a viewer can only read them. The start and due dates stay the operator's to set.

## Privacy

| Who | What they see of your calendar |
|---|---|
| You | Everything, except the details of a Todo on a private board you are not on: that is busy time |
| Another person, the operator included | Nothing, apart from the schedule fields of Todos they can read |
| An employee's session | Only the operator's calendar, with the titles of its busy blocks. Todos on private boards it is not on are busy time, and event titles from Google are left out unless the operator granted the employee on their personal board |
| An employee of a scoped department | Nothing |
| Whoever runs the host | Everything, in the database |

**Who can open a run.** Each scheduler run is a session, and its transcript holds everything listed under "What a run is
shown" below. A run on a member's calendar can be read only by that member. A run on the operator's calendar can be read
by the operator and by employees' sessions. If it read a Todo on a private board, employees' sessions that are not on that board cannot read it.

**Busy blocks on the operator's calendar.** Every employee outside a scoped department can see their titles. Keep private
appointments in Google, or give the block a neutral title such as "Appointment".

**Schedule fields belong to the Todo.** Anyone who can read a Todo can read its estimate, deadline type and other schedule
fields, whoever's calendar it is on.

**What a run is shown.** A run's session gets the titles, times, deadlines and estimates of the open Todos on your
calendar, including those on private boards you are on, and the titles of your busy blocks. It also gets your schedules,
one-day changes and rules, and the reason stored on each block, which may be an earlier run's words. These go to the
provider of the model it uses. It does not get Todo descriptions or comments. Of your Google events it gets only the
times, except that an event turned into a Todo is shown like any other Todo, with its title. It has two tools, one to
read this and one to send its changes, and no files, shell or web.

Todos on your personal board are planned on your calendar but never given to an employee, and no
[board hook](board-hooks.md#private-boards) runs for them. For what a private board hides, and
what it cannot, see [Private boards](private-boards.md). For what reaches Google, see
[What is read and written](#what-is-read-and-written).

## Backups contain your Google access

The access tokens are in `secrets/calendar/`, and `secrets/` is part of every backup. Protect your snapshots as you
would the account itself.

To leave them out:

```sh
hundredfold backup run --without-calendar-secrets
```

After restoring such a snapshot, everyone who was connected must connect Google again. Their choices and linked
Todos are kept. The option is off by default, and scheduled runs need it in their command line.
