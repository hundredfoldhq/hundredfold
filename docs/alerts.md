# Alerts

Hundredfold can message you in a chat app when something needs a person: an account has hit its limit, a sign-in has expired, or a
remote machine can't be reached. The messages are fixed text written by the gateway. They don't use a model, so they still arrive
when every engine is down.

You need a [connector](connectors.md) first. Without one there is nowhere to send an alert, and it only appears in the log.

## Choose where alerts go

Name a connector and a channel in `config.yaml`:

```yaml
notifications:
  connector: telegram
  channel: "123456789"
```

`connector` is the connector's name. If you leave it out, it is `discord`. `channel` depends on the app:

| App | `channel` |
|---|---|
| Slack | A channel ID or name, such as `"#alerts"`, or a member ID for a direct message. Add the app to the channel first |
| Discord | A channel ID |
| Telegram | A chat ID. For a private chat, this is your user ID |
| WhatsApp | A phone number in the form `"447700900000@s.whatsapp.net"` |

The setting takes effect straight away.

If you don't set it, alerts go to the first of these that exists:

1. The channel for failed cron jobs, `cron.alertConnector` and `cron.alertChannel`.
2. Your Telegram bot, when the connector under `connectors.telegram` allows exactly one person.

## Turn one kind off

Every kind is on. Set the ones you don't want to `false`:

```yaml
notifications:
  connector: telegram
  channel: "123456789"
  events:
    fallback: false
    resumed: false
```

| Kind | You are told when |
|---|---|
| `fallback` | A usage limit was reached and a chat moved to another account, engine or model |
| `paused` | A usage limit was reached and a chat is waiting for it to reset |
| `resumed` | A waiting chat has started again, or a moved chat is back where it belongs |
| `stopped` | A chat gave up: the wait ran out, a balance is empty, or its machine never came back |
| `claudeAuth` | An engine's sign-in has expired, is about to, or was refused. Despite the name it covers every engine Hundredfold can check |
| `remoteHost` | A remote machine could not be reached. With `remote.notifyWake: true`, also when one is being woken and when it is ready |
| `mcpAttach` | Agents have lost their [company tools](mcp.md) because the check at start-up keeps failing, or have them back |
| `registryFault` | Hundredfold's own database looks damaged. Leave this one on |
| `calendar` | A deadline on your calendar is at risk, or one of the [calendar notices](calendar-notifications.md) you turned on is due |

## Alerts you can't turn off

A few have no kind of their own, and always go out:

- Google Calendar needs you to connect it again.
- A remote machine can read Hundredfold's live database through a shared folder, which can damage it.
- A board member's agents have reached their monthly limit, or failed a safety check. See
  [private boards](private-boards.md#let-a-board-member-have-agents).

## Failed cron jobs

These have their own setting, so they can go to a different channel. See [Hear about failures](cron.md#hear-about-failures).

## Limits

- Alerts go to one place. You can't send different kinds to different channels.
- They are for the operator. Board members don't get them.
- An alert is lost if its connector is down, although the gateway repeats some of the important ones until one gets through.

## Related

- [Connectors](connectors.md)
- [Usage limits](usage-limits.md)
- [Engine sign-ins](engine-logins.md)
- [Fallback chains](fallback-chains.md)
