# Custom apps

A custom app adds your own tool to the dashboard: a page, a sidebar panel, live data, timers and webhooks. It is one folder in
your instance home. There is nothing to package or build, and an agent can write a working app in a single file.

A new app is off until you turn it on.

> **An app has full authority.** It can do anything the dashboard and the gateway can do. Hundredfold stops a stuck app from
> stalling everything else, but it does not sandbox it. Read an app before you turn on one you did not write.

## Ask an agent for one

Describe what you want in a chat:

> Build me an app that tracks a cooking session. Each step has a timer, and I want to see what is running in the sidebar.

The agent uses the `create-app` skill, checks the app, turns it on and tells you how to use it. You can ask for changes the same
way. Every save reloads the app.

To look at a finished one first, copy [`examples/apps/meal-prep`](../examples/apps/meal-prep) into `~/.hundredfold/apps/`. It
uses everything on this page.

## Write one yourself

Save this as `~/.hundredfold/apps/meal-prep/app.tsx`:

```tsx
import { AppLink, Button, Card, CardContent, CardHeader, CardTitle, internal, shared, useShared, type AppServerContext } from '@hundredfold/app'

export const meta = { name: 'Meal prep', version: '0.1.0', icon: 'clock' }

type Step = { title: string; minutes: number; status: 'waiting' | 'running' | 'done'; labelled: boolean }

// Shared data: live in every open tab, in the server functions and from the command line.
export const steps = shared.list<Step>('steps')

// Server functions run in the gateway.
export const server = {
  /** Add a prep step. */
  async addStep(input: { title: string; minutes: number }, ctx: AppServerContext) {
    return steps.push({ title: input.title, minutes: input.minutes, status: 'waiting', labelled: false })
  },

  /** Start a step's timer. */
  async startStep({ id }: { id: string }, ctx: AppServerContext) {
    const step = steps.get(id)
    if (!step) throw new Error(`no step ${id}`)
    await steps.update(id, { status: 'running' })
    // Durable: it survives restarts.
    await ctx.timers.after(step.minutes * 60_000, 'stepDone', { id }, { key: `step:${id}` })
  },

  /** Called by the timer. */
  stepDone: internal(async ({ id }: { id: string }, ctx: AppServerContext) => {
    const step = await steps.update(id, { status: 'done' })
    await ctx.host.notify(`${step.title} is done`)
  }),
}

// The page, at /apps/meal-prep.
export default function MealPrep() {
  const list = useShared(steps)
  return (
    <Card>
      <CardHeader><CardTitle>Meal prep</CardTitle></CardHeader>
      <CardContent>
        {list.map(step => (
          <div key={step.id}>
            {step.title} · {step.status}
            {step.status === 'waiting' && <Button onClick={() => server.startStep({ id: step.id })}>Start</Button>}
          </div>
        ))}
      </CardContent>
    </Card>
  )
}

// The sidebar view. Without it, the sidebar item opens the page.
export function Panel() {
  const running = useShared(steps).filter(s => s.status === 'running')
  return (
    <div>
      {running.map(s => <div key={s.id}>{s.title}</div>)}
      <AppLink to="/">Open full view</AppLink>
    </div>
  )
}

// What `hundredfold app meal-prep help` prints above the functions.
export const skill = `
Tracks a cooking session as steps with timers.
Add steps in order with addStep (title, minutes), then start them with startStep.
`
```

Check it, turn it on and try it:

```sh
hundredfold app check meal-prep
hundredfold app enable meal-prep
hundredfold app meal-prep addStep --title "Roast chicken" --minutes 40
hundredfold app meal-prep state steps
```

`check` finds type errors and common mistakes without running the app. The step you add from the command line appears at once in
every open tab.

## What an app can have

Each part is an export of `app.tsx`, and every one is optional.

| Export | What you get |
|---|---|
| `default` | A page, opened as a tab |
| `Panel` | A panel in the sidebar |
| `server` | Functions that run in the gateway, called from the page, the command line or an agent |
| `shared.*` values | Data that is live on every screen and kept across restarts |
| `settings` | A settings form in **Settings > Apps** |
| `webhooks` | Secret addresses other services can call |
| `background` | A task that runs for as long as the app is on |
| `search`, `commands` | Results in [search and the command palette](search.md) |
| `skill` | Instructions that tell your agents how to use the app |

Server functions can also set timers that survive a restart, message a chat, ask a side session a question and wait for the
answer, create Todos, read Notes and send through a [connector](connectors.md). The [App reference](apps-reference.md) has them all.

### Take a webhook

```ts
export const webhooks = {
  /** Called by the label printer when a label is out. */
  async printed(req: WebhookRequest, ctx: AppServerContext) {
    const { stepId } = req.json as { stepId: string }
    await steps.update(stepId, { labelled: true })
    return { status: 204 }
  },
}
```

Each webhook gets an address with a secret in it, so the caller needs no login. Find it in **Settings > Apps**, under
**Webhooks**, or with `hundredfold app meal-prep webhooks`. If an address leaks, rotate it in the same place, and the old one stops
working at once.

### Watch something in the background

```ts
export const printer = shared.value<{ online: boolean; checkedAt: number }>('printer', { online: false, checkedAt: 0 })

/** Whether the label printer answers. */
async function reachable(url: string) {
  return fetch(url, { method: 'HEAD' }).then(reply => reply.ok, () => false)
}

export const background = {
  async start(ctx: AppBackgroundContext) {
    while (!ctx.signal.aborted) {
      await printer.set({ online: await reachable(ctx.settings.printerUrl as string), checkedAt: Date.now() })
      await ctx.sleep(30_000)        // resolves early when the task is stopped
    }
  },
  stop() {},                         // optional: release what start() opened
}
```

## Use an app

Each app that is on gets an icon in the sidebar on a computer and an entry on a phone. Press the icon to open its panel, or its
page when it has no panel. Drag the icon into the workspace to open the page in a pane.

![A chat beside the Meal prep app, which shows three steps, one with a running timer](../assets/screenshots/headline-light.webp)

Agents use apps too. They run the same commands you do, so you can say "start the chicken timer" in a chat and watch the page
change. `hundredfold app list` shows every app, and `hundredfold app <id> help` explains one.

To move an app in the sidebar, on the phone's bottom bar or in **More**, use the navigation lists in [Settings](workspace.md).

## Put an app in a note

An app can stand among the words of one of [your own notes](notes.md), and it works there as it does in its tab.

- **Put it in:** drag the app's icon from the sidebar to where you want it in the note. A line shows where it will go. Dropped near
  the sides or the foot of the note, it opens beside the note instead. Or type `/` in the note and pick the app by its name, which
  is the way on a phone. You can also ask an agent to put it there.
- **Use it:** press in it. Your keys are then the app's, and nothing in the note changes. **Escape** brings you back to the note.
  With the keyboard, go to the app with the arrow keys and press **Enter**. A ring shows that it is selected.
- **Resize it:** drag its right or bottom edge, or the corner. Its menu has **Small**, **Medium** and **Large**.
- **Move it:** point at it and drag the handle at its left, or choose **Move up** or **Move down** in its menu. A moved app starts
  again, so what was typed in it and not saved is gone.
- **Take it out:** choose **Remove from the note** in its menu. The app itself and its data stay.

Putting an app in, moving it, resizing it and taking it out can each be undone, and everybody with the note open sees them.

An app can stand on the note's canvas as well. Press **Show as canvas** first, and then:

- **Put it there:** drag the app's icon from the sidebar on to the canvas. An outline shows where it will go. Or open the card an app is
  in, and drag the app out by the handle at its left. Near the sides or the foot it opens beside the note, as on the page.
- **Use it:** press it once to select it, and press it again to use it. It then stands in front of everything else. **Escape** brings you back to
  the canvas, with the app selected, and **Enter** takes you in again.
- **Move and resize it:** select it, then drag it by its bar or its middle, or by a corner. The arrow keys move it too, and its menu has
  **Small**, **Medium** and **Large**.

If somebody else or an agent moves, resizes, changes or covers an app while you use it, you have to press it again. An app that is in the
text of the note is in the note's card on the canvas, and works there once you have opened the card. On a phone, where a
canvas is only looked at, an app shows its name and **Open**, which opens it in its own tab.

An app in a note opens at its first page. To have it open at another, go there in the app and choose **Always open here** in its
menu. Other readers then press **Start** once, and after that it starts by itself for them in that note. When somebody changes the page, it
waits for them again.

Sharing a note shows which apps are in it, to people who can't use them too. They see a box in the app's place, and the rest of the note
works as before.

In a note an app's page runs in the same sandboxed frame as in the Linux and phone apps, in the browser too. What an app can't do
there, below, it can't do in a note.

## In the Linux and phone apps

The Linux, Android, iPhone and iPad apps run your apps like the browser does: the page, the panel, palette commands, shared
data, timers, webhooks, background tasks and notifications. There, an app's page runs in a sandboxed frame that can't reach the installed app
itself or another app's page. So a few things a page can do in the browser, it can't do there:

- `fetch` anything but its own server functions, or show an image from another website. Do that in a server function.
- Keep more than a little on the device. `localStorage` and `sessionStorage` work there, up to 256 KB each per app, and each
  paired gateway has its own. What an app writes there may not be kept when your apps together store about 1 MB. Cookies, IndexedDB and the Cache API don't. Use [shared data](apps-reference.md) for anything
  that matters: it also follows you to other devices.
- Draw a menu or dialog outside its own frame.
- Give the keyboard straight to a frame inside its page, such as an embedded editor: press in the app first, then in that frame.
  It then keeps the keyboard until you press somewhere else, or leave it with Tab.
- Save a file to your computer or phone, or open a `mailto:` or `tel:` link. The app says so instead.
- Show a file from its `assets/` folder any other way than as an element's `src` or `poster`: not from a stylesheet, as a font
  or with `new Audio()`.

Links you click open in your web browser, one every few seconds, and never to the gateway's own address. An app passes
your keyboard shortcuts on to the installed app only if they open or move about, and not the two-key ones. It can't have the
installed app reload or close the window, and it closes or opens at most one tab for each click or key press. An app that
keeps taking the keyboard is stopped, soonest while you type elsewhere. A dialog an app opens says which app it is from.

The frame protects the installed app from an app's page. It does not make an app safe to run: its server functions still have
full authority on the gateway. The Mac and Windows apps don't run custom apps yet.

On Android this needs an up-to-date **Android System WebView**. With an old one, apps offer **Open in the browser** instead.

On iPhone and iPad apps have had little testing on a device yet. There, an app's `alert`, `confirm` and `prompt` show nothing, and
`confirm` always answers no, so ask in the app's own page instead. Links in an app need iOS 16.4 or later.

## Turn an app off or remove it

**Settings > Apps** lists every app with its switch, its settings, its webhooks and any error. Turning an app off keeps its data.

To delete the data too, use **Delete data** there or `hundredfold app <id> purge --yes`. That does not delete the app's files:
remove the folder yourself.

## Limits

- Apps run in a browser and in the Linux, Android, iPhone and iPad apps. In the Mac and Windows apps, an app offers **Open in the browser**
  instead.
- In a browser, an app in a note needs the dashboard open at a name of letters, digits, dots and hyphens, or at an address such as
  `192.168.0.10`. At an IPv6 address, or a name with an underscore, no browser shows it, and the app says so.
- A server function has 30 seconds. Longer work goes in the app's [background task](apps-reference.md#background-task) or a
  [side session](apps-reference.md#side-sessions-and-messages). A timer has the same 30 seconds.
- An app can store 5 MB of shared data and have 100 timers waiting.
- A timer can fire twice if the gateway stops while it runs, so its function should be safe to repeat.

## Related

- [App reference](apps-reference.md)
- [Search and the command palette](search.md)
- [Skills](skills.md)
- [Security](security.md)
