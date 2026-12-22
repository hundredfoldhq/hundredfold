# Calendar notifications

Get a notice before a block of work starts, or a list of the day's work each morning. Both are off until you turn them on.

## Turn them on

Open **Settings > Calendar** and find **Notifications**. Board members have the same switches in **Calendar settings**, in their account
menu.

| Switch | What you get |
|---|---|
| **Before work starts** | A notice when a block is about to start. **How long before** sets how early, 5 minutes by default |
| **Today's plan** | The day's blocks once, when your working day starts |

## Where they arrive

- **In the web app:** as a browser notification if you allow those, otherwise as a notice on the page.
- **On your phone:** as phone notifications, if you use the mobile app. See [below](#on-the-phone).
- **In your chat app:** the operator's also go to the channel set up for [alerts](alerts.md). A board member's are never sent there.

If the app was closed when a notice was due, you see it when you open the app, as long as it is still useful.

To stop calendar messages in the channel and keep the ones in the app:

```yaml
notifications:
  events:
    calendar: false
```

This also stops the channel's [deadline warnings](calendar-deadlines.md#get-a-message).

## On the phone

The [mobile app](desktop-and-mobile.md) sets the notices on the phone itself, so they show with the app in the background or closed. There
is no push service, and no Apple or Google account is involved. The phone asks for permission the first time the app opens with a
notice turned on.

Because the phone holds the notices, they can go out of date:

- The app sets notices for the next two days each time you open it. If you don't open it for longer, they stop.
- A block that moves while the app is closed is still announced at its old time.
- A block added while the app is closed is not announced until you open the app.
- Android may show a notice a few minutes late.

The notice shows the Todo's title and time. On Android, a locked screen hides the words unless you changed that in the phone's
settings. On an iPhone, the phone's own notification settings decide. Notices on iPhone have not been
tested yet.

If you sign out, or turn the notices off on another device, the phone stops showing them after you next open the app.

## Related

- [Calendar settings](calendar-settings.md)
- [Alerts](alerts.md)
- [Desktop and mobile apps](desktop-and-mobile.md)
