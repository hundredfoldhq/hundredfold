# WhatsApp

Connect your own WhatsApp account and talk to an agent in your "Message yourself" chat, or let people you choose write to it. Read
[Connectors](connectors.md) first for how messages become chats.

> Hundredfold joins as a linked device, the way WhatsApp Web does, through an unofficial library. WhatsApp does not support this,
> and could restrict an account that uses it. Use a number you can afford to lose.

## Connect it

1. Add the connector to `config.yaml`:

   ```yaml
   connectors:
     whatsapp: {}
   ```

2. Open **Settings > Connectors** and press **Reload**. A QR code appears under **WhatsApp** within a few seconds.
3. On your phone, open WhatsApp, go to **Linked Devices**, choose **Link a Device**, and scan the code.
4. The code disappears once the phone is linked. Send yourself a message in WhatsApp, and the agent answers there.

You only scan once. The link is kept in `~/.hundredfold/.whatsapp-auth`. Anyone who copies that folder can use your WhatsApp
account, so treat it like a password.

If you keep the link somewhere else with `authDir`, give it a folder of its own. Hundredfold marks that folder with a
`.hundredfold-credential-dir` file and won't attach or serve anything in it, so keys left there stay covered if you change
`authDir` again. It won't start WhatsApp with a folder that holds your home or the instance folder.

WhatsApp unlinks its devices if you don't use the phone for about two weeks.

## Let other people write to it

With no `allowFrom`, only your own "Message yourself" chat reaches the agent. To let someone else in, add their number, with the
country code and no `+` or spaces:

```yaml
connectors:
  whatsapp:
    allowFrom: ["447700900000@s.whatsapp.net"]
```

They write to your number, and the agent answers **as you**, from your account.

WhatsApp identifies some contacts by an internal ID that ends in `@lid` in place of their number. Hundredfold looks up the number
behind that ID and matches it against your list. If WhatsApp has not supplied the number, the message is refused and **Activity**
says why.

## Private memory

Your "Message yourself" chat can use private memory with nothing to set. If you also write to the linked number from another
phone, set `operatorId` to that phone's number, in the same form as `allowFrom`. See
[Say which account is yours](connectors.md#say-which-account-is-yours).

## Settings

| Key | What it does | Default |
|---|---|---|
| `allowFrom` | Who may write to it, besides you | Nobody |
| `operatorId` | Your second number, whose chat may use private memory | None |
| `authDir` | Where the link to your account is kept | `~/.hundredfold/.whatsapp-auth` |
| `employee` | The agent that answers | The main assistant |

## Limits

- Groups, channels and broadcasts are ignored.
- Photos, videos, documents and voice messages reach the agent with or without a caption. A voice message arrives as
  an audio file and is not turned into text. Stickers and video notes are ignored.
- Each item of an album is a message of its own, so sending several photos at once can get several replies.
- Settings shows each WhatsApp connector's own QR code, under **WhatsApp** or under its instance.

## Common problems

| What you see | What to do |
|---|---|
| No QR code | Press **Reload** and wait ten seconds. The gateway's machine needs internet access |
| It worked, then stopped, and Activity says the connection closed with `401` | The device was unlinked. Delete the `.whatsapp-auth` folder, press **Reload** and scan again |
| Someone you listed gets no answer | Check the number's form. If it is right, look in **Activity** for a line saying no phone number is known for their linked ID |

## Related

- [Connectors](connectors.md)
- [Security](security.md)
