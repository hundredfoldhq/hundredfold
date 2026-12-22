# Extra tools for agents

Agents can use any tool that comes as an MCP server. Three are ready to turn on: a web browser, web search and page fetching. You
can add your own, and choose which agents get them.

These come on top of the [company tools](mcp.md), which every agent has already.

**Not every engine takes every server.** Check the table before you rely on one:

| Engine | Servers that run a command | Servers at a URL |
|---|---|---|
| Claude, opencode, Muse Code | Yes | Yes |
| Hermes | Yes | No |
| Codex | Yes, but without the variables under `env` | No |
| Grok, Pi, Antigravity | No | No |

So web search, which needs a key in `env`, does not work on Codex. An engine with web tools of its own keeps those either way.

## Give agents a browser

```yaml
mcp:
  browser:
    enabled: true
```

This runs [Playwright's MCP server](https://github.com/microsoft/playwright-mcp) through `npx`, which downloads it on first use.
Set `provider: puppeteer` to use Puppeteer instead.

> The browser is on as soon as `config.yaml` has an `mcp:` section, even one that is about something else. To add other tools without it,
> set `browser.enabled` to `false`.

## Add web search

1. Get an API key for [Brave Search](https://brave.com/search/api/).
2. Put it in the gateway's environment as `BRAVE_API_KEY`.
3. Add this to `config.yaml`:

   ```yaml
   mcp:
     search:
       enabled: true
       apiKey: "${BRAVE_API_KEY}"
   ```

Without a key the tool is left out, and the log says so.

## Add page fetching

```yaml
mcp:
  fetch:
    enabled: true
```

This reads a web page as text. It runs a Python tool through `uvx`, so install [uv](https://docs.astral.sh/uv/) first.

## Add your own server

Put it under `mcp.custom`, with a name you choose. A server that runs a command:

```yaml
mcp:
  custom:
    project-data:
      command: npx
      args: ["-y", "@example/project-data-mcp"]
      env:
        PROJECT_TOKEN: "${PROJECT_TOKEN}"
```

A server at a URL:

```yaml
mcp:
  custom:
    tracker:
      type: http
      url: "https://tracker.example.com/mcp"
      headers:
        Authorization: "Bearer abc123"
```

- Leave `type` out for an older server that uses SSE.
- `${NAME}` is filled in from the gateway's environment in `env` only. In `headers` it is sent as written, so the value has to be in
  the file.
- Set `enabled: false` on a server to keep its settings and stop using it.

Changes apply to chats that start afterwards.

## Choose which agents get them

An agent gets every server you turn on. To change that, set `mcp` in its file in `org/`:

```yaml
name: research-lead
mcp: [search, fetch, hundredfold]
```

| Value | The agent gets |
|---|---|
| Not set, or `true` | Every server |
| A list | Only those. Include `hundredfold` to keep the company tools |
| `false` | None, the company tools included |

Agents in a [scoped department](departments.md) get only the servers their department lists, whatever their own file says.

## Before you add a server

A server that runs a command is a program running on your machine as you. Hundredfold keeps its own access token from it and does
nothing more to contain it. Add only servers you trust. What an agent reads through one can also contain instructions written by
somebody else. See [Security](security.md#what-agents-read-can-steer-them).

## Related

- [Company tools](mcp.md)
- [Agents](agents.md)
- [Configuration](configuration.md)
