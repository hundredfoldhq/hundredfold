# Quickstart: checking projects by hand

Use a sandbox instance: its own home, its own port, made-up data. `$G` is its address and `$T` its
operator token. Make departments `platform` and `growth`, each with a few Todos.

## API

```bash
api() { curl -s -H "authorization: Bearer $T" -H 'content-type: application/json' "$@"; }
api -X POST "$G/api/departments/platform/projects" -d '{"name":"Website"}'      # ref platform.website
api -X POST "$G/api/work-items" -d '{"title":"Fix the menu","department":"platform.website"}'
api "$G/api/work-items?department=platform.website&rootsOnly=true"
api "$G/api/work-items?department=platform.website&department=growth.launch"    # several projects
api "$G/api/work-items?department=platform.-"                                   # in no project
api -X POST "$G/api/work-items" -d '{"title":"x","department":"platform.nope"}' # 400 project_unknown
```

Then check:

1. Move the Todo to `growth`: its id is the same, `project` is null, and `project_changed` is in its
   events with the reason `department_moved`.
2. Make it a sub-Todo of a Todo in another project, then detach it. Its project follows each time.
3. Assign a Todo in Website to an employee of Growth: it stays in Platform.

## Web

1. Open the Platform board and its title menu. Press Website. The link ends `platform.website`.
2. Open the menu, tick Website and Launch, press "Show 2 projects". Reload.
3. "Open in its own tab", then reload the app: the tab is there with its filters.
4. Repeat at 390×844, in light and dark.
5. Open the several-project link as a member of Platform only: Website's Todos show, with the note
   that part of the board is not available.

## Privacy

1. On a personal board, make a project with a distinctive name.
2. As another user, and as a session of an employee not on it, look for the name in lists, search,
   `list_departments`, and the error for a wrong ref.

## Rollback

Start the previous release on the same home: it boots and shows every Todo. Move a filed Todo to
another department there. Start the new build: it boots and logs one dropped membership.
