# Use Hundredfold from Claude

You can connect claude.ai, Claude Desktop and Claude Code to your instance. From any conversation there you can then read your Todos,
hand work to an agent and see how it is going.

This is off by default. It needs a [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/) with Cloudflare Access in
front of your instance, because claude.ai reaches it over the internet. No other sign-in service is supported.

> **An allowed email has your authority over Todos and agents.** It can read what you read, private boards included, and start work
> that spends your AI usage. Allow your own address and nobody else's.

## Before you start

- Your instance is published at a hostname through a Cloudflare Tunnel. This page uses `hundredfold.example.com`.
- A Cloudflare Access application covers that hostname, with a policy that lets only you in.
- You know two values from the Access application: your team domain, such as `acme.cloudflareaccess.com`, and the **Application Audience
  (AUD) Tag**.

## Turn it on in Hundredfold

Add this to `config.yaml`. You don't need to restart.

```yaml
gateway:
  remoteMcp:
    enabled: true
    resourceUrl: https://hundredfold.example.com/mcp
    access:
      teamDomain: acme.cloudflareaccess.com
      aud: "<your AUD tag>"
    allowedEmails:
      - you@example.com
```

The email is the one you sign in to Cloudflare Access with. If you have an [owner account](people.md) in Hundredfold, use the same
address for both.

## Set up Cloudflare Access

In the Access application's advanced settings, turn on **Managed OAuth** and set:

1. **Allowed redirect URIs:** add `https://claude.ai/api/mcp/auth_callback` and `https://claude.com/api/mcp/auth_callback`.
2. For Claude Code, allow localhost clients and loopback clients. Any program on a computer can then ask to connect, and the
   Access sign-in is what stops it, so keep the policy to you alone.
3. A short access token lifetime, such as 15 minutes.

Your browser's normal sign-in does not change.

Claude's servers can't answer a "prove you're human" page. If Bot Fight Mode is on for your domain, add IP Access rules that allow
Anthropic's outbound addresses for connectors. Take them from
[Anthropic's list](https://platform.claude.com/docs/en/api/ip-addresses). Leave "Under Attack" mode off.

## Connect Claude

Try Claude Code first, because it shows errors most clearly:

```bash
claude mcp add --transport http hundredfold https://hundredfold.example.com/mcp
```

Then run `/mcp` inside Claude Code and sign in when the browser opens.

For claude.ai and Claude Desktop, open **Settings**, then **Connectors**, and add a custom connector with the address
`https://hundredfold.example.com/mcp`. Sign in on the Access page.

Now ask: "What is waiting for me in Hundredfold?"

## What Claude can do

- Read Todos, chats, agents, cron jobs, spending and shared files, and search your knowledge.
- Create, edit, comment on, assign, move, close and archive Todos.
- Hand work to an agent, which starts it, and send a message to a chat.
- Read and change your [calendar](calendar.md) and [Notes](notes.md), unless you have turned those off.

It can't change settings, edit cron jobs or run commands on your machine itself. The agents it starts can, as always.

Nothing pushes an agent's answer back to Claude. Ask again later to see it. Everything Claude does here appears in Hundredfold under a
chat called "Remote MCP connector".

## Cut it off

Any of these takes effect on the next request:

- Set `enabled: false`.
- Add the address to `gateway.remoteMcp.deniedEmails`.

Removing yourself from the Access policy stops new sign-ins, but a token already given out works until it expires.

## If it doesn't connect

Every request is logged in **Activity** on a line that starts with `[remote-mcp]`. A refused one gives a reason:

| Reason | What to do |
|---|---|
| Nothing is logged at all | The request never arrived. Check the tunnel, and that Cloudflare isn't showing Claude a challenge page |
| `misconfigured` | `teamDomain`, `aud` or `allowedEmails` is missing |
| `not-allowed` | The address you signed in with isn't in `allowedEmails` |
| `cut-off` | The address is in `deniedEmails` |
| `bad-credential` | `teamDomain` or `aud` doesn't match the Access application |
| `expired` | Sign in again |

If Claude can't find where to sign in, Access may be blocking the pages that tell it. Add a second Access application with a **Bypass**
policy for exactly these two paths, which hold nothing secret: `/.well-known/oauth-protected-resource` and
`/.well-known/oauth-protected-resource/mcp`.

## Related

- [Company tools](mcp.md)
- [Behind a proxy or tunnel](behind-a-proxy.md)
- [Security](security.md)
- For contributors: [how it works](internals/remote-mcp.md)
