# Run it in Docker

Agents work without asking for permission, so on your own machine they can reach everything your account can. In a container they
reach only the folders you mount. Use Docker when you want that limit.

The image has two engines, Claude Code and Codex. The others are not included, and neither are Python and `ffmpeg`, so
[local speech](voice-setup.md) and Telegram voice messages don't work in it as shipped.

## Start it

You need Docker with Compose, and a copy of the [Hundredfold repository](https://github.com/hundredfoldhq/hundredfold). Compose
builds the image from it.

1. In `docker-compose.yml`, find **Project mounts** and add a line for each folder the agents may work in:

   ```yaml
   - ${HOME}/code/my-project:/work/my-project
   - ${HOME}/code/design-system:/work/design-system:ro   # read only
   ```

2. Build and start it:

   ```bash
   docker compose up -d --build
   ```

3. Sign in to Claude Code. Run this in a real terminal, use `/login`, then quit:

   ```bash
   docker compose exec hundredfold claude
   ```

   For Codex, run `docker compose exec hundredfold codex login --device-auth`.

4. Get a pairing code:

   ```bash
   docker compose exec hundredfold hundredfold pair
   ```

5. Open `http://localhost:7777` and enter the code. Each browser needs this once.

When you give an agent a folder to work in, use the path inside the container, such as `/work/my-project`.

You can't reuse the Claude sign-in from a Mac. It is kept in the Mac's keychain, so the container needs its own.

## What the container can reach

- **Mounted folders.** Agents can change or delete anything in them without asking. Add `:ro` where reading is enough.
- **Its own data**, including your engine sign-ins and connector tokens.
- **The internet**, without restriction. Treat anything you mount as something an agent could send elsewhere.

It can't reach the rest of your files or your other programs. The dashboard is published on `127.0.0.1`, so other machines can't
open it. To reach it from elsewhere, see [Behind a proxy or tunnel](behind-a-proxy.md).

## Settings

Put these in a file called `.env` beside `docker-compose.yml`, then run `docker compose up -d`:

| Variable | What it does | Default |
|---|---|---|
| `HUNDREDFOLD_PORT` | The port, both inside the container and on your machine | `7777` |
| `TZ` | The time zone, such as `Europe/London`. Cron jobs without their own zone use it | `UTC` |

Change the port only this way. The variable wins over `gateway.port` in `config.yaml`, and **Settings** refuses to change the port
while it is set.

Everything else is in [`config.yaml`](configuration.md), as on any instance.

## Everyday commands

```bash
docker compose ps                                        # is it running and healthy
docker compose logs -f hundredfold                       # follow the log
docker compose restart hundredfold                       # restart it
docker compose exec hundredfold hundredfold status       # run any hundredfold command
```

Three commands work differently here: `setup`, `start` and `restart` are refused inside the container. Use
`docker compose up -d` and `docker compose restart hundredfold`.

## Your data

Your data is in three Docker volumes, which survive restarts and rebuilds.

| Volume | What it holds |
|---|---|
| `hundredfold-home` | The Hundredfold home: config, chats, Todos, agents, skills |
| `hundredfold-claude` | The Claude Code sign-in, settings and conversations |
| `hundredfold-codex` | The Codex sign-in and settings |

`docker compose down` keeps them. **`docker compose down -v` deletes them**, and everything in them.

To [back up](backups.md), mount a folder for the snapshots, such as `- ${HOME}/hundredfold-backups:/backups`, and write to it.
Without the mount, snapshots are lost at the next rebuild.

```bash
docker compose exec hundredfold sh -c 'hundredfold list && hundredfold backup run --root /backups'
```

## Upgrade

Get the new version of the repository, take a backup, and build again:

```bash
git pull
docker compose up -d --build
```

You stay signed in and paired. If you are coming from a release with the product's old name,
[move your volumes first](upgrading.md#docker).

## Fix a problem

| What you see | What to do |
|---|---|
| The page doesn't load | Look in `docker compose logs hundredfold`. A mistake in `config.yaml` stops the container from starting, and the log says what it is |
| Agents can't find a project | It isn't mounted, or the agent uses a path from your machine. Check with `docker compose exec hundredfold ls /work` |
| `Author identity unknown` when an agent commits | Set `GIT_AUTHOR_NAME`, `GIT_AUTHOR_EMAIL`, `GIT_COMMITTER_NAME` and `GIT_COMMITTER_EMAIL` under `environment` in `docker-compose.yml` |
| Agents can read a mounted folder but not write to it | On Linux, the folder must be writable by user id 1000 |
| `unhealthy` in `docker compose ps` | The gateway is running but not answering. Restart it, then read the log |

## Limits

- One container runs one instance. For a second one, use a separate copy with its own volumes and port.

## Related

- [Security](security.md)
- [Upgrade](upgrading.md)
- [Backups](backups.md)
- [Logs and troubleshooting](logs.md)
- For contributors: [how it works](internals/docker.md)
