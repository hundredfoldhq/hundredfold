---
# Who runs your scheduler sessions. null = a plain session with no employee.
employee: null
# engine, model and effort of a run; null = the instance's defaults. A value your operator has not
# allowed holds your runs until it is changed.
engine: null
model: null
effort: null

# Minutes. A Todo with no estimate gets this one.
defaultEstimateMin: 30
# The shortest block work is cut into.
defaultMinChunkMin: 30
# Time kept free of work around meetings and between work blocks.
bufferBeforeMeetingMin: 0
bufferAfterMeetingMin: 10
bufferBetweenBlocksMin: 0
# A break after this long without one; null = off.
breakAfterMin: null
breakMin: null
# A run does not move a block that starts within this long.
freezeWindowMin: 60
# How far ahead work is planned, in days.
horizonDays: 14
# Warn this many working days before a deadline.
warnMarginDays:
  soft: 1
  hard: 2
# How many missed occurrences of a repeating Todo may pile up.
stackLimit: 5
# Whether new Todos on your personal board are scheduled for you.
autoScheduleNewPersonalTodos: false
# AI runs: whether the scheduler's AI runs happen for you at all. false stops every one (the hourly run, a run a
# change asks for, Run now) and so spends nothing; your blocks are still placed by the settings above. Missing means true.
# hourly: whether the hourly run includes your calendar.
runs:
  enabled: true
  hourly: true
# A day this full (percent) is marked.
dayLoadWarnPercent: 85
notify:
  blockStart: false
  leadMin: 5
  dailyPlan: false
---
<!--
Your rules, in your own words, one per line. The scheduler session reads them as judgement calls
within the hard rules (pins, fixed times, unavailable time and days off always win). For example:

- Nothing before 10:00 on Mondays.
- Deep work in the morning; admin after 15:00.
- Keep Friday afternoons light.
-->
