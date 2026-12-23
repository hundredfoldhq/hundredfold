# Install Hundredfold: a guide for your agent

You are an AI agent, and the person you work for has asked you to install Hundredfold and get it set up. Follow these steps in order on their machine. A person can follow them too.

Hundredfold is a gateway that runs on the user's own computer. It drives the agent CLIs they already have (Claude Code, Codex, opencode and others) and gives them a web dashboard at `http://127.0.0.1:7777`. You are done when the dashboard answers and the user has the link and a pairing code.

These steps are for macOS and Linux, and for WSL on Windows. For Docker, follow [docs/docker.md](https://github.com/hundredfoldhq/hundredfold/blob/main/docs/docker.md) instead.

## Rules

- **Get a yes before you start the gateway.** Tell the user: Hundredfold runs agents with their permission prompts turned off, as your own account. They can read, change and delete anything that account can. Docker limits them to the folders it is given. Then ask whether to start it, and wait for the answer. If nobody can answer, stop before step 4 and say what is left to do.
- Work as the user's normal account. Never run `npm` or `hundredfold` with `sudo`.
- Ask before you install system packages or change the user's Node version.
- If `~/.hundredfold` already exists, Hundredfold is already set up here. Do not run `setup --force`, `nuke` or delete that folder: they erase the user's agents and history. Run `hundredfold status`, tell the user what you found, and ask.
- Never read, copy or print credentials. Signing in to an engine is the user's step.
- Leave the gateway on `127.0.0.1`. Do not expose it to a network unless the user asks.

If your commands run in a sandbox, you need network access and permission to write outside the project folder.

## 1. Check the machine

```bash
node --version                 # 22.14 or newer; 24 is best
npm --version
ls -d ~/.hundredfold           # should not exist yet
npm view hundredfold version   # decides step 2
```

- **Node is missing or older than 22.14:** install Node 24 the way the user already manages Node (nvm, fnm, Homebrew), or ask them.
- **On Linux,** `ldd --version` should say glibc 2.34 or newer (Debian 12, Ubuntu 22.04, RHEL 9). On an older one, or on Alpine, two modules have to be compiled after the install: `hundredfold setup` stops and prints the command for each.
- **At least one engine must be installed and signed in:** `claude`, `codex`, `opencode`, `grok`, `hermes`, `muse`, `agy` or `pi`. Being one of them yourself is not proof: Hundredfold does not pass an `ANTHROPIC_API_KEY` from the environment on to Claude Code, for example. Step 3 checks Claude Code and Codex.

## 2. Install the `hundredfold` command

**If `npm view hundredfold version` printed `0.34.0` or newer:**

```bash
npm install -g hundredfold
```

npm 12 may say it skipped some install scripts. Hundredfold does not need them.

**If it printed `0.0.0`,** that is a placeholder with nothing in it. Build from source, which takes a few minutes:

```bash
git clone --depth 1 https://github.com/hundredfoldhq/hundredfold.git
cd hundredfold
npx -y pnpm@10.6.4 install
npx -y pnpm@10.6.4 build
cd packages/hundredfold
npm pack
npm install -g ./hundredfold-*.tgz
```

**If npm fails with `EACCES`,** its global folder belongs to root. Give the user their own instead of using `sudo`, then run the install again:

```bash
npm config set prefix ~/.npm-global
export PATH="$HOME/.npm-global/bin:$PATH"   # add this line to their shell profile too
```

Check it: `hundredfold --version` prints a version.

## 3. Set up

First ask the user who they want to start with, and wait for the answer:

| They want | Add to the command |
|---|---|
| **Just the assistant:** one general agent. The default | nothing |
| **Software team:** principal, senior and junior developers, a QA for each, and a release engineer | `--team software-team` |

Tell them this before they choose: in the software team, two things start by themselves. A board hook starts the Release Engineer to take a first look whenever work is ready for them, and another starts it to clean up when a Todo is closed. Each start uses their AI account. They can turn both off under **Hooks** in the dashboard. The Release Engineer is also able to merge a pull request and close a Todo. It is told to do that only for a Todo they labelled `auto-merge`, which is an instruction and not a lock.

Then run setup. For the assistant alone, or if nobody can answer, that is:

```bash
hundredfold setup
```

They can still choose the team in the dashboard, or add it later. If they chose the software team, run `hundredfold setup --team software-team`.

This creates `~/.hundredfold`, lists the engines it found and warns about Claude Code or Codex when it is signed out. It asks questions only in an interactive terminal; the user can choose the names in the dashboard later. If it reports no engine, help the user install one and sign in, then run `hundredfold setup` again: it moves the new home to that engine. The team is only added once there is an engine for it, so keep `--team` in the command. If the engine they want is signed out, ask them to run the sign-in command it prints. If it says port 7777 is in use, run `hundredfold setup --port <free port>` and use that port from here on.

## 4. Start it

Once the user has said yes (the first rule above):

```bash
hundredfold start --daemon
```

It returns when the dashboard answers and prints its address. It keeps running after you finish, but not after a reboot. (A service or script that does its own waiting can add `--no-wait`.)

## 5. Hand over to the user

```bash
hundredfold pair
```

This prints a one-time code that lasts five minutes, so run it last. Then tell the user:

1. Open the dashboard address and enter the code.
2. A short wizard asks for a company name, a look and an engine, and who to start with, unless you added the software team. After it, a first chat introduces the team or helps them create an agent, shows one take a task, and offers to schedule a job.
3. If the code runs out, `hundredfold pair` prints another. `hundredfold stop` and `hundredfold start --daemon` stop and start the gateway.

If the gateway is on a remote machine, they can reach it from their own with `ssh -L 7777:127.0.0.1:7777 <user>@<host>` and open `http://127.0.0.1:7777`.

## If something goes wrong

| What you see | What to do |
|---|---|
| `no shipped binary of … works on this system` | Run the command it prints. It needs `python3`, `make` and `g++`. |
| `hundredfold: command not found` | npm's global `bin` folder is not on `PATH`: add `$(npm prefix -g)/bin`. If it is, you installed the `0.0.0` placeholder: build from source. |
| Port already in use | `hundredfold setup --port <free port>`, then start again. |
| The first chat fails or never answers | The engine is signed out, or the chosen model is not available. Have the user sign in, or pick another model in the chat. |
| Anything else | `hundredfold status`, and the log in `~/.hundredfold/logs/gateway.log`. |
