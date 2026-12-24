# The site's screenshots

The pictures in the README, the docs and the landing page, and the clip of an app changing while somebody talks, all come
from one throwaway instance of an invented company, Larkfield Suppers. Retake them after a change to how the app looks:

```sh
pnpm build
scripts/site-screenshots.sh shots          # every shot, light and dark: about three minutes
scripts/site-screenshots.sh shots todos-board engines      # only these
node e2e/site-shots/publish.mjs shots      # once you have looked at them: into assets/
```

`publish.mjs` needs the whole set, and stops before it changes anything if a picture is missing. It writes `assets/screenshots/<shot>[-phone]-<light|dark>.webp`, the clips as `.webm`, and
three older names (`assets/todos.png`, `chat.png` and `org-map.png`). Look at every picture first: they
are public.

| Shot | What it shows |
|---|---|
| `headline`, `headline-before`, `headline-hearing` | A spoken conversation with an agent beside the person's own app: after the app changes, before it, and while the person is talking. Also the clip |
| `todos-board`, `needs-you`, `decision` | The board, what waits on the operator, and a decision in a chat |
| `calendar-week`, `calendar-at-risk` | The plan for the week, and why a deadline will be missed |
| `engines`, `fallback` | Two Claude accounts and Codex, and a chat that moved off the account at its limit |
| `organization`, `terminal`, `chat` | The org map, split panes with a live terminal, and a chat on a phone |

Desktop shots are 1440×900 and phone shots 390×844, both at twice the pixels. The headline is also taken at 1120×700
(`headline-close` and so on), for a page that shows it small. `todos-board`, `calendar-week`,
`decision` and `engines` are taken at both sizes; `chat` is phone only.

## What is real

The interface, the gateway and everything on the screen that came about by using them: the Todos, the decisions, the plan the
calendar made, the fallback, the terminal's output. Nothing is drawn over or edited afterwards. Four things stand in for what
a demo cannot have:

- **The engines.** `stand-in-claude.mjs` answers as the script in `company.mjs` and `engine-script.mjs` says, so every agent's
  words are written by hand, as are the token counts and account usage it reports. What it *does* it really does: the app in
  the headline changes because the agent's turn runs `hundredfold app meal-prep startStep` and `moveStep`.
  `stand-in-codex.mjs` only reports its account's usage, for Engines. It runs no turn.
- **Speech.** `stand-in-speech.mjs` answers for speech-to-text and text-to-speech, where the gateway's providers would call a
  service. The voice conversation around it is the gateway's own, words appearing as they are heard included. How long
  anything takes is no measurement, the "First audio in" line that follows a spoken reply least of all.
- **The clock.** `preload.mjs` holds the company at Tuesday 9 March 2027, 10:12 in the morning and 17:40 for the headline, so
  a retake shows the same day. Chats are moved back through the morning (`seed-day.mjs`).
- **The machine's name**, which Engines and a terminal's tab show: `larkfield`.

The instance starts in an environment of its own, with nothing of the shell it is started from, and can reach nothing but this
machine. A shot is refused if the page shows this machine's name, its user, a path, the token or an internal id.

## Changing a shot

`company.mjs` holds the company: its agents, Todos, chats and the owner's week. Keep it invented, with no real people,
customers or brands. `day.mjs` lists the morning's shots, `headline.mjs` is the evening's. To look around in the instance, set
`HUNDREDFOLD_SHOTS_THEME=light` and `HUNDREDFOLD_SHOTS_HOLD=1`.
