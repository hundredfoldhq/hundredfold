# Discord

Connect a Discord bot so that you can talk to an agent in a server or by direct message. Read [Connectors](connectors.md) first for
who can use it and how messages become chats.

## Create the bot

1. Open the [Discord Developer Portal](https://discord.com/developers/applications) and create an app.
2. On the **Bot** page, press **Reset Token** and copy the token. Discord shows it once.
3. On the same page, under **Privileged Gateway Intents**, turn on **Message Content Intent**. The bot can't connect without it.
4. On the **Installation** page, choose the link Discord provides. In the default settings for a server install, add the `bot`
   scope with these permissions: View Channels, Send Messages, Send Messages in Threads and Read Message History.
5. Open the install link and add the bot to your server.

## Connect it

1. In Discord, turn on **Developer Mode** in the advanced settings. You can then right-click yourself, a server or a channel to
   copy its ID.
2. Add the token and the IDs to `config.yaml`:

   ```yaml
   connectors:
     discord:
       botToken: "..."
       allowFrom: ["123456789012345678"]
       guildId: "234567890123456789"
       channelId: "345678901234567890"
   ```

   Keep the quotes around IDs in `allowFrom`. Without them an ID is read as a number and never matches.
3. In **Settings > Connectors**, press **Reload**.
4. Write in the channel. The bot answers there.

You can fill in the same fields in **Settings > Connectors**.

## Your own direct message

Set `operatorId` to your user ID, in quotes. Then your direct message with the bot can use private memory. A server channel,
a thread and a group message never read a private store. See [Say which account is yours](connectors.md#say-which-account-is-yours).

## Limit where it answers

The bot answers **every message** it can see from the people you allow. It does not wait to be mentioned. So give it a channel of its own:

| Key | What it does | Without it |
|---|---|---|
| `allowFrom` | The user IDs it answers | It answers everyone |
| `guildId` | The one server it answers in | Any server it has joined. With it set, direct messages are ignored |
| `channelId` | The one channel it answers in | Every channel it can see. Direct messages still work |

A thread has an ID of its own, so with `channelId` set the bot does not answer in that channel's threads.

## Common problems

| What you see | What to do |
|---|---|
| `An invalid token was provided` in **Activity** | Reset the token in the Developer Portal and copy it again |
| The connector stops with an error about disallowed intents | Turn on **Message Content Intent** |
| It answers nobody | Check that the IDs in `allowFrom` are user IDs and are in quotes |
| Direct messages get no answer | Remove `guildId` and use `channelId` instead |

## Related

- [Connectors](connectors.md)
- [Alerts](alerts.md)
- [Security](security.md)
