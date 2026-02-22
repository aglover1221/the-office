# The Office

Discord bot that gives Claude Code agents their own Discord identity. Each agent is a separate bot user (one process = one bot token = one agent). Agents respond when @mentioned and see the full channel conversation.

## Build & Run

```
npm install
npm run build
npm start
```

## Dev

```
npm run dev
```

## Deployment

Runs on a VPS (216.81.248.3) via Docker. To deploy changes:

```bash
# Build locally, sync dist, rebuild container
npm run build
ssh Ubuntu@216.81.248.3 'rm -rf ~/office/dist'
scp -r dist Ubuntu@216.81.248.3:~/office/dist
ssh Ubuntu@216.81.248.3 'cd ~/office && docker compose down && docker compose build --no-cache && docker compose up -d'
```

Check logs: `ssh Ubuntu@216.81.248.3 'cd ~/office && docker compose logs --tail 30'`

## Environment Variables

| Variable | Required | Description |
|---|---|---|
| `DISCORD_TOKEN` | Yes | Bot token from Discord Developer Portal |
| `AGENT_NAME` | No | Display name for the agent (default: "Agent") |
| `AGENT_DESCRIPTION` | No | System prompt context, e.g. "a senior engineer who reviews PRs" |
| `DATA_DIR` | No | SQLite storage path (default: "data") |
| `CLAUDE_TIMEOUT` | No | Process timeout in ms (default: 300000) |

## Architecture

```
@mention in Discord
  → bot.ts (MessageCreate handler)
    → fetches last 50 channel messages for context
    → strips @mention, builds prompt with channel history
    → sessions/manager.ts (queue per channel, one-at-a-time processing)
      → on new sessions, prepends [You are {agentDescription}]
      → on resume failure, retries with fresh session
      → claude/process.ts (spawns `claude -p --resume --output-format stream-json`)
        → claude/parser.ts (parses stream-json events)
      → discord/output.ts (formats tool uses, results, text → Discord chunks)
  → Bot replies in channel
```

### Key Files

- **`src/bot.ts`** — Discord client setup, @mention detection, channel history fetching, message routing
- **`src/index.ts`** — Entry point, reads env vars, wires Bot + SessionStore
- **`src/sessions/manager.ts`** — Per-channel message queue, session lifecycle (create/resume/retry), abort support
- **`src/sessions/store.ts`** — SQLite persistence for channel→session_id mappings
- **`src/claude/process.ts`** — Spawns `claude` CLI as child process, streams events
- **`src/claude/parser.ts`** — Types and parsers for Claude CLI stream-json format
- **`src/discord/commands.ts`** — Slash commands: `/status`, `/sessions`, `/reset`
- **`src/discord/output.ts`** — Formats Claude output for Discord (tool use display, chunking for 2000 char limit)

### Multi-Agent Design

Each agent is a completely separate Discord bot application with its own token. Multiple agents can coexist in the same channel:
- Each only responds to its own @mentions
- Each can see all channel messages (including other agents' replies) via history fetch
- Each has its own SQLite database and session state
- `docker-compose.yml` has a template for running multiple agents as separate services

### Session Management

Sessions persist across restarts via SQLite. When a resumed session fails (expired/corrupted), the manager automatically retries with a fresh session. One message processes at a time per channel (queued); different channels process concurrently.

## Discord Bot Setup

Each agent needs its own Discord application:
1. Create application at discord.com/developers/applications
2. Bot tab: enable **Message Content Intent**, **Server Members Intent**
3. OAuth2: scopes `bot` + `applications.commands`, permissions: Send Messages, Read Message History
4. Invite to server with generated URL
