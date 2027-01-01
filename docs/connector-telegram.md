# Telegram

Connect a Telegram bot so that you can message an agent from your phone, by text or by voice. Read [Connectors](connectors.md)
first for who can use it and how messages become chats.

## Create the bot

1. In Telegram, message [@BotFather](https://t.me/botfather) and send `/newbot`. Choose a name, and a username that ends in `bot`.
2. Copy the token it gives you. Anyone with the token controls the bot.
3. Send your new bot any message.
4. Find your user ID. Before you connect the bot, open `https://api.telegram.org/bot<token>/getUpdates` in a browser with your
   token in place of `<token>`. Your ID is the number after `"from":{"id":`.

## Connect it

1. Add the token and your ID to `config.yaml`:

   ```yaml
   connectors:
     telegram:
       botToken: "123456:ABC..."
       allowFrom: [123456789]
   ```

   Write the IDs as numbers, without quotes. You can fill in **Bot Token** and **Allow From (User IDs)** in **Settings >
   Connectors** instead.
2. In **Settings > Connectors**, press **Reload**.
3. Send the bot a message. It answers as a reply to yours.

> Always set `allowFrom` here. Anyone on Telegram can find a bot by its username, and without the list it answers all of them.

When `allowFrom` holds exactly one person, that person also gets Hundredfold's [alerts](alerts.md), unless you have chosen another
place for them.

## Write to one agent

With `addressEmployees: true`, start a message with `@name` or reply to an agent's message to reach that agent. See
[Write to one agent](connectors.md#write-to-one-agent).

## Your own chat

Set `operatorId` to your numeric user ID. Then your one-to-one chat with the bot can use private memory and, with
`addressEmployees`, reach your own agents. See [Say which account is yours](connectors.md#say-which-account-is-yours).

## Voice messages

Send a voice message, an audio file or a video message, and the agent gets it as text. This needs two things:

- [Voice mode](voice-setup.md) set up in Hundredfold, because it does the transcribing.
- `ffmpeg` installed on the gateway's machine.

If either is missing, the bot tells you that it couldn't transcribe the message, and why. Recordings are transcribed one at a time.

## Groups

You can add the bot to a group. The whole group shares one chat with the agent, and `allowFrom` still decides whose messages count.

Telegram hides most group messages from bots by default. The bot sees replies to its own messages and little else. To let it read
everything, send `/setprivacy` to BotFather, turn privacy off for the bot, then remove the bot from the group and add it again.

Use [commands](connectors.md#commands) such as `/new` in a private chat. The form Telegram uses in groups, `/new@your_bot`, is not
recognised.

## Sign engines in from Telegram

If Claude or Codex is signed out while you are away, you can sign it in again from a private chat with the bot. This is off by
default:

```yaml
connectors:
  telegram:
    botToken: "123456:ABC..."
    allowFrom: [123456789]
    telegramAuth:
      enabled: true
      ownerUserIds: [123456789]
```

Everyone in `ownerUserIds` must also be in `allowFrom`.

| Command | What it does |
|---|---|
| `/auth_status` | Shows whether Claude and Codex are signed in |
| `/auth_claude`, `/auth_codex` | Starts a sign-in and sends you the link |
| `/auth_cancel` | Stops it |

If you are given a code to send back, send it as a message. The bot tries to delete it from the chat afterwards. The sign-in is given up after
a time limit, which you can change with `flowTtlSeconds`.

This signs in the gateway's own Claude and Codex, not the extra [accounts](accounts.md) you have named.

## Common problems

| What you see | What to do |
|---|---|
| `401 Unauthorized` in **Activity** | The token is wrong. Ask BotFather for it again |
| The bot never answers you | Your ID is missing from `allowFrom`, or is in quotes |
| It answers in private but not in a group | Turn privacy off, as described above |
| Errors about a conflict with another `getUpdates` request | Another program, or a second instance, is using the same token. Give each one its own bot |

## Related

- [Connectors](connectors.md)
- [Alerts](alerts.md)
- [Set up voice mode](voice-setup.md)
- [Engine sign-ins](engine-logins.md)
