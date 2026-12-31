# Slack

Connect a Slack app so that you can message an agent directly or mention it in a channel. Read [Connectors](connectors.md) first
for who can use it and how messages become chats.

The app uses Slack's Socket Mode, so Slack never needs to reach your machine.

## Create the Slack app

1. Go to [api.slack.com/apps](https://api.slack.com/apps), choose **Create New App**, then the option to create it from a manifest,
   and pick your workspace.
2. Paste this manifest and create the app:

   ```yaml
   display_information:
     name: Hundredfold
   features:
     app_home:
       messages_tab_enabled: true
       messages_tab_read_only_enabled: false
     bot_user:
       display_name: Hundredfold
       always_online: false
   oauth_config:
     scopes:
       bot:
         - app_mentions:read
         - channels:history
         - channels:read
         - chat:write
         - files:read
         - groups:history
         - groups:read
         - im:history
         - im:read
         - reactions:read
         - reactions:write
   settings:
     event_subscriptions:
       bot_events:
         - app_mention
         - message.channels
         - message.groups
         - message.im
         - reaction_added
     socket_mode_enabled: true
   ```

3. Under **Basic Information**, find **App-level tokens** and generate one with the `connections:write` scope. It starts with
   `xapp-`.
4. Install the app to your workspace, then copy the bot token from the app's OAuth page. It starts with `xoxb-`.

What the permissions are for:

| Scope | Used for |
|---|---|
| `app_mentions:read` | Seeing a mention in a channel |
| `im:history`, `im:read` | Reading direct messages |
| `channels:history`, `channels:read` | Reading threads and channel names in public channels |
| `groups:history`, `groups:read` | The same in private channels. Leave both out, with `message.groups`, if you don't need them |
| `chat:write` | Answering, and showing that the agent is working |
| `files:read` | Opening files you send |
| `reactions:read`, `reactions:write` | Acting on a reaction, and marking a message as seen |

## Connect it

1. Find your member ID in Slack: open your profile, then the menu with more options, and copy the member ID. It starts with `U`.
2. Add the tokens and your ID to `config.yaml`:

   ```yaml
   connectors:
     slack:
       appToken: "xapp-..."
       botToken: "xoxb-..."
       allowFrom: ["U0123ABCD"]
   ```

   You can fill in **App Token**, **Bot Token** and **Allowed Users** in **Settings > Connectors** instead.
3. In **Settings > Connectors**, press **Reload**.
4. Send the app a direct message in Slack. It answers in a thread under your message.

## Your own direct message

Set `operatorId` to your member ID. Then your direct message with the app can use private memory. A channel, a group message
and a reaction never read a private store. See [Say which account is yours](connectors.md#say-which-account-is-yours).

## Use it in a channel

Invite the app to the channel, then mention it: `@Hundredfold what changed this week?` It answers in a thread. Reply in that thread
to carry on. You don't need to mention it again. To hand it a file, attach it to the mention; no words are needed.

Two things to know before you add it to a busy channel:

- **It joins only its own threads.** A reply that does not mention it is answered when it has already been mentioned or has
  posted in that thread, or already has a chat for it. `allowFrom` limits this to the people you list.
- **A reaction is an instruction.** When an allowed person adds an emoji to a message, the agent is given that message and asked to
  act on the reaction. To turn this off, remove the `reaction_added` event from the Slack app.

## Commands

Slack takes any message that starts with `/` as one of its own commands. To send `/new`, `/status` or another
[Hundredfold command](connectors.md#commands), open the direct message with the app and type a space first. Commands act on the
conversation you type them in, so this manages your direct message, not a channel thread.

## Common problems

| What you see | What to do |
|---|---|
| `invalid_auth` in **Activity** | A token is wrong, or the two are swapped. `appToken` starts with `xapp-`, `botToken` with `xoxb-` |
| Direct messages work, channels don't | Invite the app to the channel and mention it |
| Mentions work, thread replies don't | The `message.channels` event or `channels:history` scope is missing. Reinstall the app after you change either |
| You can't type a direct message to the app | Allow messages in the app's **App Home** settings, under the messages tab |
| Files are ignored | Add the `files:read` scope and reinstall the app |

## Related

- [Connectors](connectors.md)
- [Alerts](alerts.md)
- [Security](security.md)
