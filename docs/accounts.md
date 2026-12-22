# Accounts

An account is one sign-in to an engine. You can add several for Claude and for opencode: a personal and a work plan, say, or two
subscriptions that share the load. The other engines use one sign-in each.

Each account has its own usage limits and its own card on the **Engines** page. When one runs out, only the chats on it are
affected.

Everything an agent reads and writes in a chat goes to the account it runs on. Use an account only for work it may see.

## Add a Claude account

Each extra Claude account lives in its own folder.

1. Sign in, on the gateway's machine and as the user who runs the gateway:

   ```bash
   CLAUDE_CONFIG_DIR=/home/me/.claude-work claude auth login
   ```

2. Give the account a name in `~/.hundredfold/config.yaml`:

   ```yaml
   engines:
     claude:
       accounts:
         work:
           configDir: /home/me/.claude-work
   ```

The account appears under Claude in **Settings > Engines** and on the **Engines** page. The sign-in you already had stays the
main one and needs no entry.

Write `configDir` as a full path with no `~` and no slash at the end, exactly as you typed it when you signed in. It can't be
the main sign-in's folder or a folder inside `~/.hundredfold`.

## Add an opencode account

Use this when you have two subscriptions or keys for the same provider. Each account becomes a provider of its own.

```yaml
engines:
  opencode:
    accounts:
      go-b:
        provider: opencode-go-b            # a new name, used in model names
        base: opencode-go                  # the provider it copies
        keyEnv: OPENCODE_GO_B_API_KEY      # the variable that holds the key
        label: Go (second)                 # optional, shown in the app
```

1. Add the block above.
2. Set the variable in the environment that starts the gateway, such as its service file. A key written in `config.yaml` is
   refused.
3. Restart the gateway from a place where the variable is set.
4. Run `hundredfold doctor`. It reports an account whose key or provider it can't use. It looks for the key in your own shell,
   so set the variable there too.

The account's models then appear beside the originals, as `opencode-go-b/glm-5` and so on.

| Key | What it does |
|---|---|
| `provider` | The account's own provider name: lower-case letters, digits, dots, dashes |
| `base` | The provider to copy. Leave it out, with `keyEnv` and `models`, to name the sign-in opencode already has |
| `keyEnv` | The environment variable with the key. It needs a name of its own, not a standard one such as `OPENAI_API_KEY` |
| `label` | The name shown in the app |
| `models` | Offer only these models, named without the provider. Default: all of them |
| `usageLimits` | A monthly allowance to measure against. See [opencode](engines-opencode.md#usage-limits) |

## Choose an account for an agent

For Claude, set the folder in the agent's file:

```yaml
engine: claude
claudeConfigDir: /home/me/.claude-work
```

For opencode, the model name carries the account:

```yaml
engine: opencode
model: opencode-go-b/glm-5
```

## Choose an account for a chat

Open the model picker and choose **Switch engine…**. Claude and opencode are listed once for each account.

![The engine list in a new chat, with Claude listed as Balanced, Main login and work, and opencode listed by account](../assets/docs/accounts-picker.png)

- **Own login** is the account the agent normally uses.
- **Balanced (by headroom)** appears when you share load between accounts. **Main login** then picks the main sign-in alone.

## Share the load between accounts

A balanced group spreads new chats over several accounts. The accounts with more allowance left get more of them.

In **Settings > Engines**, find the engine, press **Add a balanced group** (or **Add a balanced opencode group**) and tick the
accounts. In `config.yaml` it is the first entry of the engine's fallback chain:

```yaml
engines:
  claude:
    accounts:
      work: { configDir: /home/me/.claude-work }
    fallback:
      - group:
          - { engine: claude }                  # the main sign-in
          - { engine: claude, profile: work }
```

For opencode, the group names accounts only. To include the sign-in opencode already has, name it as an account first, with
`provider` alone:

```yaml
engines:
  opencode:
    model: opencode-go/glm-5
    accounts:
      go-a: { provider: opencode-go }           # the sign-in opencode already has
      go-b: { provider: opencode-go-b, base: opencode-go, keyEnv: OPENCODE_GO_B_API_KEY }
    fallback:
      - group:
          - { engine: opencode, profile: go-a }
          - { engine: opencode, profile: go-b }
```

A chat stays on the account it started with. If that account reaches its limit, the chat moves to another in the group.
[Fallback chains](fallback-chains.md) covers groups in full. To use up one account before it resets, see
[Account boost](account-boost.md).

An account you add but put in no group and no chain is used only by the agents and chats you give it.

## Accounts on another machine

An agent that works [on another machine](remote-execution.md) uses the sign-in on that machine. To put it on a different Claude
folder there, set `remoteClaudeConfigDir` in the agent's file:

```yaml
remoteHost: build-server
remoteUser: me
remoteClaudeConfigDir: /home/me/.claude-work
```

To let agents on that machine fall back to a second Claude account there, name it with its host:

```yaml
engines:
  claude:
    accounts:
      build-spare:
        remoteHost: build-server
        remoteUser: me
        configDir: /home/me/.claude-spare     # a folder on build-server
```

Then list it in those agents' own `fallback`. The host and user must match the agent's. A remote account has no fallback chain of
its own, and agents on other machines can't use it.

## Limits

- Codex, Grok, Antigravity, Pi, Muse Code and Hermes use one account each.
- A Claude folder that an agent uses but `accounts` doesn't name has no fallback. Its chats wait for the limit to reset.
- Changing an opencode key needs a gateway restart.
- With opencode 1.x, an extra account may offer fewer models than the original provider. OpenCode 2 offers them all.

## Related

- [Usage limits](usage-limits.md)
- [Fallback chains](fallback-chains.md)
- [Engine sign-ins](engine-logins.md)
- [opencode](engines-opencode.md)
