# Sign-in

Hundredfold asks every browser to prove who it is before it opens. It is on unless `config.yaml` turns it off. When you run `hundredfold start`, the browser it
opens is signed in for you. Pair any other browser with a one-time code, or sign in there with an email and password.

## Pair another browser

1. On the gateway's machine, run:

   ```bash
   hundredfold pair
   ```

   It prints a code that works once, for five minutes. You can also press **Create pairing code** in **Settings > Pairing**, but only
   in a browser on that machine.
2. Open Hundredfold on the other device, at the address you use to reach it.
3. Enter the code on the **Pair This Browser** screen.

A paired browser has your full authority. Pair only your own devices. Give other people [an account](people.md) instead.

If you run [several instances](instances.md), name the one you want: `hundredfold -i <name> pair`.

## Remove a browser

**Settings > Pairing** lists the paired browsers and when each was last used. Unpair one there, or press **Forget this browser** to remove the one
you are using.

From the gateway's machine:

```bash
hundredfold unpair          # list paired browsers and their ids
hundredfold unpair <id>     # remove one
```

A paired browser stays paired until you remove it, so check this list if you lose a device.

## Sign in with an email

An account gives you an email and password, which is easier than a code on a borrowed or replaced device. Make yours in
**Settings > People**, under **Set up my sign-in**.

- Five wrong passwords for one email lock it for 15 minutes.
- An owner sees where each person is signed in, and can sign them out, under **Sessions** in **Settings > People**.
- A board member is signed out after 30 days without use, and after 90 days in any case.

Behind a tunnel or a proxy, set `gateway.trustedProxies` so that one person's wrong passwords don't count against everyone. See
[Behind a tunnel or proxy](behind-a-proxy.md).

## Say which account is the operator

You only need this if the instance has more than one owner account, or is about to.

Every owner runs the company. But a personal board, a calendar and personal agents belong to one person, and until you say who that is, every
owner account can read them.

1. Open **Settings > Calendar** and find **Which account is the operator?**
2. Choose your own account.
3. Press **Confirm this is my account…**. Read the list of what will close, and to whom, then confirm.

Other owners then keep every power over the company and see nothing personal to you. You see nothing personal to them either. A second owner can't
join until the first has confirmed or chosen to share.

From the gateway's machine you can do the same without the app:

| Command | What it does |
|---|---|
| `hundredfold operator-account show` | Shows whose account it is, and who changed it |
| `hundredfold operator-account set <email>` | Makes an owner's account the operator's and confirms it |
| `hundredfold operator-account unset` | Shares everything personal with every owner again |
| `hundredfold operator-account recover [<email>]` | Gets you back in |

These commands list what will change and ask first. Add `--yes` to skip the question. They refuse to run inside an agent's chat.

## Get back in

- **You can reach the gateway's machine:** run `hundredfold pair` and use the code.
- **You forgot your password:** run `hundredfold operator-account recover`. It prints a link, good once and for a day, that sets a
  new one. It also turns your account back on if somebody disabled it. The link starts with the gateway's local address, so on another
  device swap that part for the address you use.
- **A board member forgot theirs:** press **Reset link** beside them in **Settings > People**.

## Label chats with a single sign-on name

If a sign-in proxy such as oauth2-proxy sits in front of Hundredfold, it can pass on the name of the person who signed in. Hundredfold can
record that name on the chats they start:

```yaml
gateway:
  userHeader: x-forwarded-email
```

You can give a list of headers, and the first one present is used.

> This is a label, not a sign-in. The header lets nobody in and gives nobody a role. Hundredfold does not check who sent it, so make sure your
> proxy removes any copy the visitor sent.

## Settings

All of these are under `gateway` in `config.yaml`:

| Key | What it does | Default |
|---|---|---|
| `host` | The address the gateway listens on. `127.0.0.1` means this machine only | `127.0.0.1` |
| `authRequired` | Set to `false` to turn sign-in off when only this machine can connect | `true` |
| `authDisabled` | Turns sign-in off | `false` |
| `insecureAllowUnauthenticatedNetwork` | Lets the gateway start with sign-in off on an address other machines can reach | `false` |
| `userHeader` | The header above | Not set |

Two things to watch:

- Deleting `authRequired`, or leaving it empty, keeps sign-in on. With `authRequired: false` on a gateway that listens on this
  machine only, any program on the machine, and anyone who comes through a proxy or tunnel, can use Hundredfold as you. The
  gateway warns about this when it starts.
- With sign-in off there are no accounts, so nothing can be shared or confirmed. The gateway refuses to start with sign-in off on an
  address other machines can reach, unless you set `insecureAllowUnauthenticatedNetwork`. Don't.

## Related

- [People](people.md)
- [Behind a proxy or tunnel](behind-a-proxy.md)
- [Security](security.md)
