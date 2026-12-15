# Calendar and Google Calendar

The calendar plans your Todos into your week. Connecting Google Calendar lets your meetings keep work out of their
time, and shows your work blocks in Google beside them.

The calendar is off until the instance switch is on:

```yaml
calendar:
  enabled: true
```

Each person then turns their own calendar on in **Settings → Calendar**.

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
  the events read from Google and their links to Todos, and stops their sync. Their access is withdrawn at Google as far
  as Google answers. Todos made from their events stay, and so does the **Hundredfold** calendar in their Google account:
  it is theirs to delete there.
- While an account is **disabled**, nothing is read from or written to Google for it and no scheduler run is made. Its
  stored access and events are kept, and syncing goes on from where it was when the account is enabled again.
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

## Backups contain your Google access

The access tokens are in `secrets/calendar/`, and `secrets/` is part of every backup. Protect your snapshots as you
would the account itself.

To leave them out:

```sh
hundredfold backup run --without-calendar-secrets
```

After restoring such a snapshot, everyone who was connected must connect Google again. Their choices and linked
Todos are kept. The option is off by default, and scheduled runs need it in their command line.
