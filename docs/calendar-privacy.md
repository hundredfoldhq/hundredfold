# Calendar privacy

Each person has their own calendar and nobody else can open it, not even the operator. This page says what others can still see, and what
to expect when you give board members calendars.

## Who sees what

| Who | What they see of your calendar |
|---|---|
| You | Everything. A Todo on a private board you are not on shows as busy time |
| Another person | Nothing, apart from the schedule fields of Todos they can read |
| [Your own agents](calendar-agents.md#agents-of-your-own), and agents acting for you | Your calendar, with the titles of your blocked time and Google events |
| Other agents, on the operator's calendar | The calendar, with the titles of blocked time. Google events and Todos on private boards they are not on show as busy |
| Other agents, on a board member's calendar | Nothing |
| Agents in a [scoped department](departments.md) | Nothing |
| Whoever runs the host | Everything, in the database |

Where several owner accounts share an instance, they all see the operator's calendar until somebody
[confirms which account is the operator](calendar-settings.md#which-account-is-the-operator).

Two things to know:

- **Schedule fields belong to the Todo.** Anyone who can read a Todo can read its estimate, deadline type and fixed time.
- **Blocked time on the operator's calendar is not private from agents.** Use a neutral title such as "Appointment", or keep the
  appointment in Google.

## What the AI is shown

A [scheduler run](calendar-scheduler.md) sends this to the provider of the model it uses:

- the titles, times, deadlines and estimates of the open Todos on your calendar, private boards included
- the titles and notes of time you blocked out
- your working hours and your rules
- the times of your Google events, without their titles, unless you turned the event into a Todo

It is not given Todo descriptions or comments. The run has no files, shell or web access.

Only you can open the chat of a run on your calendar. An owner can stop one, and sees its cost and times.

## Give a board member a calendar

There is nothing to set up. A board member opens **Calendar** at the top of their app and presses **Turn on calendar**. They can do
almost everything you can on their own calendar, with these differences:

- To change a Todo's schedule, they need to be a collaborator or an owner of its board. A viewer can only read it.
- Due dates and start dates are yours to set.
- A repeating Todo needs a board they can add Todos to. Their personal board always works.
- Your [limits on AI runs](calendar-scheduler.md#what-it-costs) apply to them, and you choose the models.
- To connect Google, they need you to [set up access](calendar-google.md#set-up-google-access) first.

## What member calendars cost you

A member's scheduler runs use your AI account, up to 30 runs a day each and with no monthly limit until you
[set one](calendar-scheduler.md#what-it-costs). They start when the member turns on their calendar.

The gateway also checks each new version of an engine before it runs anything for a member. The check is about a hundred short model
turns on your account. It is not counted in the member's spending. A member's run waits until the check has passed.

To stop a member's runs, the member can turn off **AI runs** in their settings. To take the calendar away from everyone, set
`calendar.enabled: false`.

## Choose an agent for a member scheduler

A member's scheduler runs without an agent. Once an owner [allows them agents of their own](people.md), they can choose one under
**Scheduler** in **Calendar settings**. Its runs then count against the monthly limit the owner set for that member.

## When an account is disabled or deleted

- **Disabled:** nothing syncs, no runs start and no notices are sent. Everything is kept and carries on when you enable the account
  again.
- **Deleted:** the calendar is turned off, and its Google access, Google events and settings are deleted. The Todos stay. The
  **Hundredfold** calendar in the person's Google account stays too, and is theirs to delete.

## Private words

You may see **Busy** on blocked time that somebody else can read. Its title is held back as private words, and only people and agents who can read
every private board it came from see it. This happens to titles and notes moved with
[Bring over](calendar-settings.md#bring-over), and to some that agents wrote in earlier versions.

You can still move or delete the block. Typing a new title replaces the private one.

## Related

- [Agents and your calendar](calendar-agents.md)
- [Private boards](private-boards.md)
- [People and access](people.md)
