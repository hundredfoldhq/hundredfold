# Google Calendar

Connect Google Calendar and your meetings keep work out of their time. Your work blocks show in Google too, in a calendar of their own.

Before anyone can connect, the operator sets up access in Google Cloud. It takes about 15 minutes, once for each instance, and costs
nothing. Hundredfold has no shared Google app, so there is no one-click sign-in.

## Set up Google access

Google changes its console from time to time, so a name may differ slightly from what is written here.

1. Open the [Google Cloud console](https://console.cloud.google.com/) and create a project.
2. In **APIs & Services > Library**, enable the **Google Calendar API**.
3. Open the OAuth consent screen, now called **Google Auth Platform**. Give the app a name and a support address, and choose
   **External** as the audience.
4. **Publish the app**, so that its status is **In production**. If you leave it in testing, Google ends the access every 7 days and
   you have to reconnect.
5. Under **Clients**, create a client of the type **Desktop app**. Copy its client ID and client secret.
6. In Hundredfold, open **Settings > Calendar**. Under **Google OAuth client**, paste both and press **Save client**.

You don't need to submit the app for Google's verification. Your instance doesn't need a public address.

The values are saved in `config.yaml`:

```yaml
calendar:
  google:
    clientId: 1234567890-example.apps.googleusercontent.com
    clientSecret: your-client-secret
```

## Connect your account

1. In **Settings > Calendar**, press **Connect Google**, then **Open Google**, and sign in.
2. Google warns that the app is unverified. It is your own app: choose **Advanced**, then continue.
3. Allow every permission it asks for. Hundredfold needs all four.
4. Your browser lands on a page starting `http://127.0.0.1` that does not load. That is expected. Copy the whole address from the
   address bar, paste it into Hundredfold and press **Connect**.

You have ten minutes. After that, press **Start again**.

Board members connect their own accounts the same way, from **Calendar settings** in their account menu. The warning they see is
about your instance's app. Google allows up to 100 people on an unverified app.

## Choose what is read

Each of your Google calendars has three choices:

| Choice | What it does |
|---|---|
| **Read** | Events keep work out of their time |
| **Ignore** | Events are shown, and their time stays free for work |
| **Off** | Not read |

Hundredfold keeps each event's title, its time and whether it is busy. It reads the description and guest list only when an event
becomes a Todo. It syncs every 2 minutes, and when you press **Sync now**. If Google can't be reached, it tries again after
2 minutes and then waits longer each time, up to 4 hours.

## What is written to Google

Hundredfold creates one calendar in your account, named **Hundredfold**, and writes your work blocks, fixed-time Todos and deadlines to
it. The events are marked private. To hide what they are about, turn on **Hide Todo titles in Google**: they then read "Busy
(Hundredfold)".

In your other calendars it changes one thing only: the time or title of an event you turned into a Todo, and only if you organise that
event, nobody else is invited and you own the calendar. It never creates or deletes events there, and never invites anyone.

## Change things in Google

| You change in Google | What happens |
|---|---|
| Move a work block | It stays where you put it, pinned |
| Delete a work block | It is planned again at another time |
| Rename a work block | Nothing |
| Move or rename a fixed-time Todo | The Todo follows |
| Delete a fixed-time Todo's event | The Todo loses its fixed time and gets a comment |
| Delete the **Hundredfold** calendar | Sync stops. Disconnect and connect again |

If both sides change the same thing, the later change wins.

## Use one event

Select an event on the calendar:

- **Make a Todo** puts a Todo with the same title and time on your personal board. The two then follow each other.
- **Unlink** stops them following each other. Both stay.
- **Ignore** frees the event's time for work. **Stop ignoring** takes it back.

An all-day event can be ignored, but it can't become a Todo.

## Turn events into Todos automatically

Under **Events that become Todos** in **Settings > Calendar**, add a calendar, or words to look for in the title, such as `[todo]`.
Matching events in the next 14 days become Todos with a fixed time. No agent starts on them by itself.

The Todo takes the event's title, description and guest list. It goes to your personal board unless you choose another under **New Todos
go to**, so choose one whose readers may see those.

If the event is deleted or you decline it, the Todo stays open, loses its fixed time and gets a comment.

## Disconnect

Press **Disconnect** in **Settings > Calendar**. It removes the stored access, the events read from Google and their links to Todos. The
Todos stay. You choose whether the **Hundredfold** calendar is deleted from Google as well.

If the page says **Reconnect needed**, press **Reconnect Google** and use the same account. Your choices are kept.

To switch to a different account, disconnect first. Connecting another one directly leaves the old access and the old **Hundredfold**
calendar in place.

## Backups hold your Google access

The sign-in tokens are in `secrets/calendar/` in the instance home, and every [backup](backups.md) includes them. Anyone who has a backup can read
the connected calendars, so protect your backups as you would the accounts.

To leave the tokens out:

```bash
hundredfold backup run --without-calendar-secrets
```

After restoring a backup like that, everyone has to connect Google again. Their choices and linked Todos are kept. Add the option to
your scheduled backup command too.

## Related

- [Block time and days off](calendar-time-off.md)
- [Calendar privacy](calendar-privacy.md)
- [Backups](backups.md)
