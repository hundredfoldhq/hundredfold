# Contract: the per-user scheduler config file

Path: `calendar/<owner-file>.md` in the instance home, where `<owner-file>` is `operator` for
`@operator` and `user-<id>` for `user:<id>`. Seeded from `template/calendar.md` with `wx` when
the user turns their calendar on, never overwritten by an upgrade (the `board-walk.md`
pattern), re-read at the start of every run (FR-051). Editable in the web app (Calendar
settings) as well as on disk. Problems (bad YAML, unknown keys, out-of-range values) are
shown in settings and hold runs for that user until fixed; the placer keeps working on
the last good values.

## Frontmatter (settings)

The block opens with `---` at the top of the file (blank lines or a byte order mark may come first) and closes at the next
line that is `---` alone; dashes anywhere else in it, as in a comment, close nothing.

| key | type | default | meaning |
|---|---|---|---|
| `employee` | string \| null | null | who runs the session; null = an employee-less session |
| `engine`, `model`, `effort` | string | instance defaults | the run's engine, model and effort |

`employee`, `engine` and `model` must be in the operator's `calendar.runs.allowed` list; a
value outside it is a config problem and holds runs (plan §3, call C15).

*(Built, call C86.)* `employee` may also name one of the calendar owner's own personal employees,
which needs no place in that list (its engine and model still do: a run on an engine the operator has not allowed is a config
problem, and so is one on a model that is not on a list the operator wrote; the model judged is the one the run will really use,
the employee's own or else the engine's configured one, and is never swapped). A name that is another person's personal employee, or a file in a
personal department with no row behind it, is a problem whatever the list says, when the file is saved and
when a run starts. Turning a calendar on makes the planner and writes its name here, where its person may
have one and the file names none; turning it off and on again makes no second. An upgrade writes nothing:
for a calendar already on, the settings page offers it, by `POST /api/calendar/planner`. Removing that
employee in the app sets `null`, in the same action.

| key | type | default | meaning |
|---|---|---|---|
| `defaultEstimateMin` | int | 30 | fallback estimate (Q3) |
| `defaultMinChunkMin` | int | 30 | FR-023 |
| `bufferBeforeMeetingMin` | int | 0 | FR-025 |
| `bufferAfterMeetingMin` | int | 10 | FR-025 |
| `bufferBetweenBlocksMin` | int | 0 | FR-025 |
| `breakAfterMin`, `breakMin` | int \| null | null | a break after continuous work; null = off |
| `freezeWindowMin` | int | 60 | FR-026 |
| `horizonDays` | int | 14 | A2 |
| `warnMarginDays` | `{soft: n, hard: n}` | `{soft: 1, hard: 2}` | FR-032, in working days |
| `stackLimit` | int | 5 | FR-044 default for new series |
| `autoScheduleNewPersonalTodos` | bool | false | FR-020 |
| `runs` | `{enabled: bool, hourly: bool}` | `{enabled: true, hourly: true}` | `enabled`: whether any AI run happens for this user (false stops the hourly run, a change's run, a quick fix's and Run now, and nothing is recorded or spent; placement goes on; call C75). `hourly`: whether this user takes part in the hourly run |
| `dayLoadWarnPercent` | int | 85 | FR-035 |
| `notify` | `{blockStart: bool, leadMin: n, dailyPlan: bool}` | `{blockStart: false, leadMin: 5, dailyPlan: false}` | FR-037 |

## Body (rules)

Free Markdown the session reads as the user's rules, for example:

```markdown
- Nothing before 10:00 on Mondays.
- Deep work in the morning; admin after 15:00.
- Keep Friday afternoons light.
```

## The settings form

Settings → Calendar shows the same file twice: a form over the settings, and the file itself. The form changes only the
lines of the settings it is used on (`PATCH /api/calendar/config`, call C35). Comments, keys it does not change and the
rules below stay. It may tidy the spacing of settings laid out by hand (extra spaces, indents, repeated blank lines).
While the file has a problem the form is read-only, and the problem is shown beside its line in the file.

Changes made one after another are written in turn, each on the version the one before it left. When one is not saved,
because the file changed or for any other reason, the ones after it are not sent either. All of them stay in a notice
until the person saves them again or leaves them, and the form takes no other change until then.

The session applies the rules as judgement within the hard rules; the gateway never parses
the body. A rule the session cannot honour is reported in the run's summary.
