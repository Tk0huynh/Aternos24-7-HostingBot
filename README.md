# 🤖 Aternos 24/7 Hosting Bot — v3.4 Discord Panel Edition

A Minecraft bot that keeps an Aternos server online 24/7 by automatically joining it with a Mineflayer-based bot. Now with a **live Discord control panel**, **server online/offline announcements**, **player-aware mode** (bot leaves for real players and rejoins when the server is empty), plus Telegram notifications.

Perfect for SMPs or small multiplayer servers that shut down when no players are online.

---

## ✨ What's New in v3.4

*   **🎛️ Discord Control Panel** — a live, pinned panel inside your Discord channel with buttons for Connect, Disconnect, Reconnect, Chat, Command, Status, Player mode and Help. With only a webhook, it becomes a live **read-only status panel** (webhooks cannot receive button clicks).
*   **📣 Server Online / Offline Announcements** — `@everyone` is pinged when the server comes online, or after it has been unreachable for 3 minutes (configurable). Works with both a Discord bot channel and a plain webhook.
*   **👥 Player-Aware Mode** — when a real player joins, the bot leaves so they get their slot. While out, it pings the server and rejoins automatically as soon as the server is empty again, keeping it alive.
*   **💬 Slash & Text Commands** — `/bot ...` slash commands everywhere, panel buttons/modals, and optional `!` text commands in the control channel.
*   **🔐 Permission Control** — Manage Server permission, server owner or `adminUserIds` whitelist decide who can use the panel.

### Carried over from v3.0

*   **📲 Telegram Notifications** — get pinged on connect / disconnect / kick.
*   **🔔 Discord Webhook Notifications** — still supported as a fallback / alternative.
*   **🧩 Modular Codebase** — split into clean modules (bot manager, player guard, Discord bridge, notifications).
*   **🛡️ Hardened** — crash recovery, leak-safe interval registry.
*   **Auto-Connect**, **Infinite Uptime**, **Smart Reconnect** (exponential backoff + throttle detection), **Plugin Support** (Paper/Spigot/Bukkit, auto-auth included).

---

## 🛠️ Requirements

*   **GitHub Account**
*   **Aternos Server**
*   **Node.js 20+** (Docker image uses Node 22 LTS) or a **Render / Railway / Docker** account
*   **Common Sense!** 🧠

### 🐳 Deploying to Railway (or any Docker host)

This repo ships with a `Dockerfile` (Node 22 LTS, production deps only).
Point the service at this repository and deploy. The bot serves no web page, so
it needs no domain or port. To change settings, edit `settings.json` and redeploy
(or set the environment variables described below).

---

## 🎛️ Discord Bot + Control Panel Setup

There are two ways to connect Discord:

*   **Discord bot (recommended for the interactive panel)** — a bot application gives you buttons, pop-ups, slash commands and channel logging. Follow the setup below.
*   **Webhook only (no bot application needed)** — sends logs, `@everyone` online/offline announcements and a live **read-only** status panel. Webhooks cannot receive button clicks, so bot controls stay in the console. See [Webhook-Only Mode](#-webhook-only-mode-no-bot-token).

### 1. Create the Discord bot

1. Go to <https://discord.com/developers/applications> → **New Application** → name it (e.g. `Aternos AFK Bot`).
2. Open the **Bot** tab → **Reset Token** → copy the token. This is `botToken` / `DISCORD_BOT_TOKEN`.
3. **Privileged Gateway Intents**: leave them OFF for normal use. Only enable **Message Content Intent** if you set `discord.textCommands: true` to use `!` prefix commands.

### 2. Invite it to your server

Open this URL in a browser (replace `YOUR_APP_ID` with the Application ID from the **General Information** tab):

```
https://discord.com/api/oauth2/authorize?client_id=YOUR_APP_ID&permissions=224256&scope=bot%20applications.commands
```

The permission bits `224256` grant: View Channels, Send Messages, Embed Links, Read Message History, Mention Everyone and Manage Messages (for pinning the panel). Alternatively, give the bot role **Administrator** in a private server.

### 3. Get the channel IDs

1. In Discord: **User Settings → Advanced → Developer Mode → ON**.
2. Right-click your log/announcement channel → **Copy Channel ID** → `logChannelId`.
3. Right-click the channel where the panel should live → **Copy Channel ID** → `controlChannelId`.
   * You can use the **same channel** for both — set just one ID (or both to the same value).
4. Optional: right-click the server icon → **Copy Server ID** → `guildId`. Setting `guildId` registers `/bot` slash commands instantly; without it they can take up to an hour to appear globally.

### 4. Fill in `settings.json`

```json
"discord": {
  "enabled": true,
  "botToken": "YOUR_BOT_TOKEN",
  "guildId": "YOUR_SERVER_ID",
  "logChannelId": "YOUR_LOG_CHANNEL_ID",
  "controlChannelId": "YOUR_PANEL_CHANNEL_ID",
  "mentionEveryone": true,
  "adminUserIds": [],
  "textCommands": false,
  "offlineAfterSeconds": 180,
  "webhookUrl": "",
  "events": {
    "connect": true,
    "disconnect": true,
    "kick": true,
    "chat": false,
    "players": true,
    "yield": true
  }
}
```

You can also use environment variables instead (they override `settings.json`):

| Variable | Equivalent setting |
|---|---|
| `DISCORD_BOT_TOKEN` | `discord.botToken` |
| `DISCORD_GUILD_ID` | `discord.guildId` |
| `DISCORD_LOG_CHANNEL_ID` | `discord.logChannelId` |
| `DISCORD_CONTROL_CHANNEL_ID` | `discord.controlChannelId` |
| `DISCORD_CHANNEL_ID` | Shared channel for both logs and panel |
| `DISCORD_TEXT_COMMANDS` | `true` / `false` — enable `!` text commands |
| `DISCORD_PANEL_WEBHOOK_URL` | Webhook for the read-only status panel (webhook-only mode) |
| `DISCORD_STATUS_WEBHOOK_URL` | Webhook for logs + online/offline announcements |
| `DISCORD_WEBHOOK_URL` | Legacy single webhook (fallback for both of the above) |

> Keep your bot token private. If you deploy on GitHub/Render, store it as a secret environment variable instead of committing it in a public repo.

### 5. Start the bot

On startup the bot logs into Discord, registers `/bot`, and posts (or reuses) the
pinned control panel in `controlChannelId`. The panel updates itself whenever
the bot connects, disconnects, leaves for a player, rejoins or changes status.

### Who can use the panel?

* If `adminUserIds` is **empty**: the server owner and members with **Manage Server** permission.
* If `adminUserIds` is **non-empty**: **only** those Discord user IDs (right-click a user with Developer Mode on → Copy User ID).

### Panel buttons

| Button | What it does |
|---|---|
| **Connect / Join now** | Starts the bot, or rejoins immediately while waiting for players. Player mode is paused when forced. |
| **Disconnect** | Stops the bot and pauses auto-reconnect until Connect is pressed. |
| **Reconnect** | Restarts the connection immediately. |
| **Chat** | Opens a pop-up to send a Minecraft chat message. |
| **Command** | Opens a pop-up to run a Minecraft command (e.g. `/list`, `/time set day`). Requires operator permissions on the server. |
| **Status** | Shows status, server address, players online, player mode, reconnects. |
| **Help** | Lists all controls. |
| **Player mode** | Toggles player-aware mode ON/OFF at runtime. |

### Slash commands

*   `/bot connect`
*   `/bot disconnect`
*   `/bot reconnect`
*   `/bot status`
*   `/bot chat text:<message>`
*   `/bot command text:</command>`
*   `/bot player-mode enabled:<true|false>`
*   `/bot panel` — refresh / re-post the panel
*   `/bot help`

### Optional text commands

Set `"textCommands": true` (and enable **Message Content Intent** in the Discord
Developer Portal, then restart) to use these in the control channel:

`!connect`, `!disconnect`, `!reconnect`, `!status`, `!say <text>`, `!cmd <command>`, `!playermode on|off`, `!panel`, `!help`

---

## 📣 Server Online / Offline Announcements

*   **Server ONLINE** — posted (with `@everyone` when `mentionEveryone` is true) as soon as the bot successfully joins the server.
*   **Server OFFLINE** — posted after the bot has been unable to reconnect for `offlineAfterSeconds` (default **180 seconds**). Short reconnects, kicks and periodic rejoins stay silent.
*   **Player-aware leaves are not outages** — when the bot leaves because a player joined, no offline announcement is sent.
*   Set `"mentionEveryone": false` to post the announcements without pinging anyone.
*   While the bot is out for a player, it pings the server every `check-interval` seconds and rejoins once the server is empty.

If no bot token is configured, announcements and logs are sent through the Discord
webhook and the live read-only webhook status panel is used (see [Webhook-Only Mode](#-webhook-only-mode-no-bot-token)).

---

## 👥 Player-Aware Mode (leave for players, rejoin when empty)

When enabled, the bot behaves like a polite AFK player:

1. A real player joins the server → after `leave-delay` seconds the bot disconnects, freeing their slot. (If the bot was already online with players when it spawned, it leaves after `settle-time`.)
2. While out, it pings the server with a Server List Ping every `check-interval` seconds.
3. As soon as the server reports **0 players** for `rejoin-delay` seconds, the bot rejoins to keep the server alive.
4. If the ping fails (server closed/unreachable), the bot tries to rejoin anyway — joining wakes an offline Aternos server.

Configure in `settings.json` under `utils`:

```json
"utils": {
  "player-aware": {
    "enabled": true,
    "leave-delay": 2,
    "rejoin-delay": 5,
    "check-interval": 5,
    "settle-time": 5
  }
}
```

| Setting | Default | Description |
|---------|---------|-------------|
| `utils.player-aware.enabled` | `true` | Master switch for player-aware mode |
| `leave-delay` | `2` | Seconds after a player joins before the bot leaves |
| `rejoin-delay` | `5` | Seconds the server must be empty before the bot rejoins |
| `check-interval` | `5` | Seconds between server pings while the bot is out (minimum 2) |
| `settle-time` | `5` | Seconds after spawning before checking the tab list for players already online |

Manual overrides:

*   **Player mode** button / `/bot player-mode enabled:false` — turns the rule off; if the bot was waiting for players it rejoins immediately and stays online with players.
*   **Join now** / **Connect** — while the bot is waiting, forces it back in and pauses Player mode so it stays online until you re-enable Player mode.
*   **Disconnect** — stops the bot completely (no player-aware rejoining) until Connect is pressed.

---

## 🔗 Webhook-Only Mode (No Bot Token)

If you use **only a webhook** (no Discord bot application), everything works except interactive buttons/slash commands:

*   **Server online/offline announcements** — sent by the webhook with `@everyone` (toggle with `mentionEveryone`, default offline delay 180s).
*   **Server logs** — connects, disconnects, kicks, player join/leave, player-aware leave/rejoin, etc.
*   **Live status panel** — the bot posts one status embed through the webhook and keeps editing that same message whenever its state changes (online, waiting for players, stopped, player count, player mode...). It is **read-only**: incoming webhooks cannot receive button clicks. The panel shows the console commands to use.
*   **Controls** — use the console commands: `connect`, `disconnect`, `reconnect`, `playermode on|off`, `say <text>`, `cmd <command>`, `status`, `players`.

### Two webhooks: Panel + Status (recommended)

You can use **two separate Discord webhooks** so the panel channel stays clean and never receives logs or `@everyone` pings:

| Webhook | Purpose | Env variable | Setting |
|---|---|---|---|
| **Panel** | Live read-only status panel (POST + edit same message) | `DISCORD_PANEL_WEBHOOK_URL` | `discord.panelWebhookUrl` |
| **Status** | Logs (connect, disconnect, kick, player join/leave, bot yield/rejoin) + server ONLINE/OFFLINE announcements with `@everyone` | `DISCORD_STATUS_WEBHOOK_URL` | `discord.statusWebhookUrl` |

Both fall back to the legacy single `DISCORD_WEBHOOK_URL` / `discord.webhookUrl` when not set, so one webhook still works as before.

Setup:

1. In Discord: channel settings → **Integrations → Webhooks → New Webhook → Copy Webhook URL**.
   Create one webhook in the panel channel and one in the status/log channel.
2. Put the URLs in a local `.env` file (git-ignored, automatically loaded on start) or set them as environment variables on your host:
   ```env
   DISCORD_PANEL_WEBHOOK_URL=https://discord.com/api/webhooks/....
   DISCORD_STATUS_WEBHOOK_URL=https://discord.com/api/webhooks/....
   ```
   Or set them in `settings.json`:
   ```json
   "discord": {
     "enabled": true,
     "panelWebhookUrl": "https://discord.com/api/webhooks/....",
     "statusWebhookUrl": "https://discord.com/api/webhooks/....",
     "webhookPanel": true,
     "mentionEveryone": true,
     "offlineAfterSeconds": 180
   }
   ```
   Leave `botToken` empty. Environment variables override settings; variables already set on the host take precedence over `.env`. Existing environment variables are never overwritten by `.env`.
3. Start the bot. You should see `Discord Panel : Enabled (webhook, read-only status)` in the console and the panel appear in the panel webhook's channel.
4. The panel message ID is saved in `.webhook-panel.json` (git-ignored) so restarts edit the same panel. If the panel webhook URL changes, the file is lost, or the message was deleted, a new panel is posted automatically. Set `"webhookPanel": false` to disable the webhook panel and keep only logs/announcements.

> If you want clickable buttons and `/bot` slash commands, add a Discord bot token and channel IDs as described in the section above — the interactive bot panel then replaces the webhook panel. Logs still fall back to the webhook if the bot channel is unavailable.

### Legacy single webhook with a bot

If a bot token + channel is configured, logs go to the bot channel first and the webhooks are only used as a fallback. `DISCORD_WEBHOOK_URL` / `DISCORD_STATUS_WEBHOOK_URL` log everything; a webhook configured in `settings.json` follows the `events` toggles.

---

## 🚀 Setup Guide

We have made setup super easy! Check out the guide below:

[**Detailed Google Doc Guide**](https://docs.google.com/document/d/1Fl0dRzP6O30ehp5-QcaB11IobF8I1JJhKUipzCWiCYA/edit?tab=t.0).

---

## 📲 Telegram Notifications (Optional)

1. Message **@BotFather** on Telegram → `/newbot` → copy the **bot token**.
2. Send any message to your new bot, then open:
   `https://api.telegram.org/bot<TOKEN>/getUpdates` → find your **chat id**.
3. In `settings.json`:
   ```json
   "telegram": {
     "enabled": true,
     "botToken": "123456:ABC-DEF...",
     "chatId": "123456789",
     "events": { "connect": true, "disconnect": true, "kick": true }
   }
   ```

---

## ⚙️ Project Structure

```
├── index.js                  # Entry point (wires everything together)
├── settings.json             # Your configuration (edit this)
├── .env.example              # Template for git-ignored .env secrets (webhooks/tokens)
├── src/
│   ├── config.js             # Settings loader with defaults merge
│   ├── state.js              # Central bot state (incl. player-aware state)
│   ├── control.js            # Control API shared by Discord & console
│   ├── keepalive.js          # Memory monitor
│   ├── bot/
│   │   ├── botManager.js     # Lifecycle, reconnect, manual stop/start, yield
│   │   ├── playerGuard.js    # Leaves for players, pings & rejoins when empty
│   │   └── modules/          # antiAfk, autoAuth, chatMessages, movement,
│   │                         # combat, avoidMobs, beds, chat, position
│   ├── discord/
│   │   ├── bridge.js         # Discord client, panel, buttons, slash/text cmds
│   │   ├── panel.js          # Panel embed + buttons builder
│   │   ├── webhookPanel.js   # Read-only live status panel for webhook-only mode
│   │   └── settings.js       # Discord config/env resolver
│   ├── notifications/        # Discord channel/webhook + Telegram + serverStatus
│   └── utils/
│       ├── logger.js
│       ├── helpers.js
│       ├── loadEnv.js        # Loads .env without overriding host env vars
│       └── serverPing.js     # Server List Ping while the bot is out
```

### Key settings

| Setting | Default | Description |
|---------|---------|-------------|
| `server.ip` / `server.port` | — | Your Aternos server address |
| `bot-account.username` | — | Bot's in-game name |
| `bot-account.type` | `offline` | `offline` (cracked) / `microsoft` / `mojang` |
| `utils.auto-auth.password` | — | Auth password for AuthMe-style plugins |
| `utils.chat-messages` | — | Auto chat messages + repeat delay (seconds) |
| `utils.player-aware.enabled` | `true` | Leave when a player joins, rejoin when empty |
| `discord.enabled` | `false` | Discord integration (bot + webhook) |
| `discord.botToken` | — | Discord bot token for the panel & channel logs |
| `discord.logChannelId` | — | Channel for logs + online/offline announcements |
| `discord.controlChannelId` | — | Channel for the control panel (can be the same) |
| `discord.mentionEveryone` | `true` | Ping `@everyone` for online/offline announcements |
| `discord.offlineAfterSeconds` | `180` | Wait before announcing the server offline |
| `discord.adminUserIds` | `[]` | Whitelist of Discord user IDs allowed to control the bot |
| `discord.textCommands` | `false` | Enable `!` prefix commands in the control channel |
| `discord.panelWebhookUrl` | - | Webhook for the live read-only panel only (falls back to `webhookUrl`) |
| `discord.statusWebhookUrl` | - | Webhook for logs + online/offline announcements (falls back to `webhookUrl`) |
| `discord.webhookUrl` | - | Legacy single webhook used for both panel and status |
| `discord.webhookPanel` | `true` | Post/edit a live read-only status panel when using webhook only |
| `telegram.enabled` | `false` | Telegram notifications |

### Console commands

When the bot runs in a terminal, you can type: `status`, `players`, `connect`, `disconnect`, `reconnect`, `playermode on|off`, `say <text>`, `cmd <command>`, `help`.

---

## ⚠️ Disclaimer

This project is not affiliated with Aternos, Mojang, or Microsoft. Use at your own risk. Misuse may violate platform terms of service. This bot does not bypass Aternos queue limits; it only keeps the server active once it is online.

> 🔐 **Security note:** `settings.json` contains your passwords (auth password + Discord bot token). If you fork this into a **public** repository, keep the repo private or use environment variables.

---

## ❤️ Credits

*   **Slobos (Discord: sloboscc)** — Original creator & idea. (The GOAT 🐐)
*   **Mr.Juice (Discord: Mr.Juice3046)** — Updates, Guide, & Maintenance.
*   **amiraref955-wq** — v3.0 Advanced Edition.
*   **v3.4** — Discord control panel, online/offline announcements, player-aware mode.

**License**: MIT License
