# Behind a proxy or tunnel

Put a reverse proxy or a tunnel in front of the gateway to open the app from other machines, with HTTPS and your own address. The
gateway itself stays on `127.0.0.1`.

This page covers what the proxy has to pass on, and one setting that lets the gateway see who is signing in.

## Before you start

Whoever gets past the sign-in can run agents on your machine. Check that `config.yaml` asks for one:

```yaml
gateway:
  host: 127.0.0.1
  authRequired: true
```

`hundredfold setup` writes both. Sign-in stays on if `authRequired` is missing. Only `authRequired: false` or `authDisabled: true`
turns it off, and then everybody who comes through the proxy gets in. See [Security](security.md).

## What the proxy must do

- **Pass WebSockets.** Live updates, terminals and voice use them.
- **Keep the `Host` header** the browser sent, or put it in `X-Forwarded-Host`. If it does neither, pages load but never update by
  themselves.
- **Set `X-Forwarded-Proto: https`** when it handles HTTPS, so sign-in cookies are marked as secure.

## Tell the gateway about your proxy

The gateway limits failed sign-ins by address. Behind a proxy, everybody appears to come from the proxy's own address. List the
proxy, and the gateway uses the visitor's address instead:

```yaml
gateway:
  trustedProxies: ["127.0.0.1", "::1"]
  clientIpHeader: cf-connecting-ip
```

| Key | What it does | Default |
|---|---|---|
| `gateway.trustedProxies` | Addresses or ranges (such as `10.0.0.0/24`) of your own proxies | none |
| `gateway.clientIpHeader` | The one header your proxy puts the visitor's address in. Without it, `X-Forwarded-For` is used | not set |

Both apply as soon as you save the file.

> **List only your own proxies.** Anybody who can connect from a listed address can pretend to be any visitor. Don't list a wide
> range, and don't leave the gateway's port open to the network as well.

## Examples

### Cloudflare Tunnel

With `cloudflared` on the same machine, point the tunnel at `http://127.0.0.1:7777`. Don't set `httpHostHeader`, which would replace
the `Host` header.

```yaml
gateway:
  trustedProxies: ["127.0.0.1", "::1"]
  clientIpHeader: cf-connecting-ip
```

### Caddy

Caddy passes the headers and WebSockets without extra settings:

```text
hundredfold.example.com {
  reverse_proxy 127.0.0.1:7777
}
```

```yaml
gateway:
  trustedProxies: ["127.0.0.1", "::1"]
```

### nginx

nginx needs each part spelled out:

```nginx
location / {
  proxy_pass http://127.0.0.1:7777;
  proxy_http_version 1.1;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Proto $scheme;
  proxy_read_timeout 1h;
}
```

```yaml
gateway:
  trustedProxies: ["127.0.0.1", "::1"]
```

If the proxy runs on another machine or in a container, list its address instead of `127.0.0.1`.

## How sign-ins are limited

| Limit | Counted for |
|---|---|
| 5 failed sign-ins in 15 minutes | One email address |
| 20 failures in 15 minutes | One visitor's address |
| 100 failed sign-ins in 15 minutes | The whole instance |

After the last one, only addresses that have signed in within the past 30 days can sign in, until the 15 minutes have passed.
People who are already signed in, and paired browsers, are not affected by any of these.

Without `trustedProxies`:

- Behind a proxy on the same machine, the limit for each address is off. The other two still apply.
- Behind a proxy on another machine or in a container, everybody shares one address. Twenty failures from anybody then block new
  sign-ins for everybody for 15 minutes.

## If something doesn't work

| What you see | What to check |
|---|---|
| Pages load, but nothing updates until you refresh | WebSockets, and the `Host` header |
| People are told to wait before signing in, though they typed the right password | `trustedProxies` |
| The gateway doesn't start after you edit the list | An entry isn't a valid address or range. The error names it |

## Related

- [Sign-in](sign-in.md)
- [Security](security.md)
- [People](people.md)
- [Use Hundredfold from Claude](remote-mcp.md)
- For contributors: [how it works](internals/behind-a-proxy.md)
