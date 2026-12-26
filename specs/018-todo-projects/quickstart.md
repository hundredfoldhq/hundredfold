# Quickstart: checking projects by hand

Use a sandbox instance: its own home, its own port, made-up data. `$G` is its address and `$T` its
operator token. Make departments `platform` and `growth`, each with a few Todos.

## API

```bash
api() { curl -s -H "authorization: Bearer $T" -H 'content-type: application/json' "$@"; }
api -X POST "$G/api/departments/platform/projects" -d '{"name":"Website"}'      # ref platform:website
api -X POST "$G/api/work-items" -d '{"title":"Fix the menu","department":"platform:website"}'
api "$G/api/work-items?department=platform:website&rootsOnly=true"
api "$G/api/work-items?is.project=platform:website&is.project=growth:launch"    # several projects
api "$G/api/work-items?department=platform:-"                                   # in no project
api -X POST "$G/api/work-items" -d '{"title":"x","department":"platform:nope"}' # 400 project_unknown
api "$G/api/work-items?department=platform:nope"                                # 400 project_unknown, not an empty list
```

Then check:

1. Move the Todo to `growth`: its id is the same, `project` is null, and `project_changed` is in its
   events with the reason `department_moved`.
2. Make it a sub-Todo of a Todo in another project, then detach it. Its project follows each time.
3. Assign a Todo in Website to an agent of Growth: it stays in Platform.

## Web

1. Open the Platform board and its title menu. Press Website. The link ends `platform:website`.
2. Open Everything, and tick Website and Launch in the Project filter. Reload.
3. "Open in its own tab", then reload the app: the tab is there with its filters.
4. Repeat at 390×844, in light and dark.
5. Open the several-project link as another owner, with one of the projects on a board they cannot read:
   the other's Todos show, with the note that part of the board is not available.

## Calendar

1. Turn the calendar on, give a Todo in Website an estimate and auto-schedule it. Its block, and its row
   in the Agenda, say Platform and Website.
2. Write "Website work before 11:00" in the calendar's rules and press Run now. The run's summary says
   whether it applied the rule.
3. Make a repeat in Website, and one under a Todo that is in Website. Move that Todo to another project:
   the second repeat's next Todo is in the new one, the first's still in Website.

## Privacy

1. On a personal board, make a project with a distinctive name.
2. As another user, and as a session of an agent not on it, look for the name in lists, search,
   `list_departments`, and the error for a wrong ref.

## Rollback

Start the previous release on the same home: it boots and shows every Todo. Move a filed Todo to
another department there. Start the new build: it boots and logs one dropped membership.
