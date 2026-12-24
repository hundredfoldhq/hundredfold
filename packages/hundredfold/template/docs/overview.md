# {{portalName}} Overview

{{portalName}} is a lightweight AI gateway daemon that wraps professional AI CLI tools as "engines." It is published as `hundredfold`.

## Core Principle

**{{portalName}} is a bus, not a brain.** All AI intelligence comes from the engines natively. {{portalName}} adds no custom agentic loop and focuses on routing, scheduling, and connectivity. The canonical engines are claude, codex, antigravity, grok, pi, hermes, opencode, musecode.

The company operating model is in [company-doctrine.md](company-doctrine.md). The public blocks are Agents, Todos, Chats, and Notes.

## What {{portalName}} Does

- **Gateway**: Single Node.js process that accepts messages from multiple sources and routes them to AI engines
- **Connectors**: Modular input/output adapters (Slack, Discord, Telegram, WhatsApp, the web UI; iMessage is not implemented)
- **Cron**: Scheduled AI jobs with hot-reloadable configuration
- **Organization**: Agent personas with departments, ranks, Todos, and inter-agent sessions
- **Skills**: Markdown instruction sets that engines read and follow natively
- **Self-modification**: {{portalName}} can edit its own config, skills, cron jobs, and org structure at runtime

## How It Differs from Custom Agentic Frameworks

Traditional approaches build custom tool-calling loops, manage context windows, and implement retry logic. {{portalName}} leaves those behaviors to the selected engine and connects it to company state and external systems.

## Directory Structure

```
~/.hundredfold/
  config.yaml          # Gateway configuration
  sessions/
    registry.db        # SQLite session registry
  CLAUDE.md            # Shared operating instructions; AGENTS.md is a link to it
  board-walk.md        # Rules for the hourly board walk
  docs/                # These reference docs
  knowledge/           # Notes and other files agents can search
  skills/              # Skill directories with SKILL.md files
  cron/
    jobs.json          # Cron job definitions
    runs/              # Run logs (JSONL)
  apps/                # Custom apps, one folder each
  org/
    <department>/
      department.yaml  # Department config
      <name>.yaml      # Agent persona
  logs/                # Application logs
```
