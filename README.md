# 🤖 Aternos 24/7 Hosting Bot — v3.2 Advanced Edition

A Minecraft bot that keeps an Aternos server online 24/7 by automatically joining it with a Mineflayer-based bot — with a **modular architecture**, and **Telegram notifications**.

Perfect for SMPs or small multiplayer servers that shut down when no players are online.

---

## ✨ What's New in v3.0

*    **📲 Telegram Notifications** — get pinged on connect / disconnect / kick
*    **🔔 Discord Notifications** — same reliable webhook system as before
*    **🧩 Modular Codebase** — split into clean modules (bot manager, modules, notifications)
*    **🛡️ Hardened** — crash recovery, leak-safe interval registry

### Carried over from v2.x

*    **Auto-Connect**: automatically joins your server.
*    **Infinite Uptime**: prevents AFK kicks and server shutdowns.
*    **Smart Reconnect**: exponential backoff + throttle detection.
*    **Plugin Support**: works with Paper/Spigot/Bukkit (auto-auth included).

---

## 🛠️ Requirements

*   **GitHub Account**
*   **Aternos Server**
*   **Render Account** (for free 24/7 hosting)
*   **Common Sense!** 🧠

### 🐳 Deploying to Railway (or any Docker host)

This repo ships with a `Dockerfile` (Node 22 LTS, production deps only).
Point the service at this repository and deploy. The bot serves no web page, so
it needs no domain or port. To change settings, edit `settings.json` and redeploy.

---

## 📜 Discord log

In Discord: channel settings → Integrations → Webhooks → New Webhook → Copy Webhook URL.
Set it as the `DISCORD_WEBHOOK_URL` variable on the service. The bot then logs connects,
disconnects, kicks and in-game chat to that channel. It also pings `@everyone` when the server
comes online, or has been unreachable for 3 minutes.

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

## 💬 Discord Notifications (Optional)

Set `discord.enabled` to `true` and paste your webhook URL into `discord.webhookUrl`.

---

## ⚙️ Project Structure

```
├── index.js                  # Entry point (wires everything together)
├── settings.json             # Your configuration (edit this)
├── src/
│   ├── config.js             # Settings loader with defaults merge
│   ├── state.js              # Central bot state
│   ├── keepalive.js          # Memory monitor
│   ├── bot/
│   │   ├── botManager.js     # Lifecycle, reconnection engine
│   │   └── modules/          # antiAfk, autoAuth, chatMessages, movement,
│   │                         # combat, avoidMobs, beds, chat, position
│   └── notifications/        # Discord webhook + Telegram + dispatcher
```

### Key settings

| Setting | Default | Description |
|---------|---------|-------------|
| `server.ip` / `server.port` | — | Your Aternos server address |
| `bot-account.username` | — | Bot's in-game name |
| `bot-account.type` | `offline` | `offline` (cracked) / `microsoft` / `mojang` |
| `utils.auto-auth.password` | — | Auth password for AuthMe-style plugins |
| `utils.chat-messages` | — | Auto chat messages + repeat delay (seconds) |
| `discord.enabled` | `false` | Discord webhook notifications |
| `telegram.enabled` | `false` | Telegram notifications |

---

## ⚠️ Disclaimer

This project is not affiliated with Aternos, Mojang, or Microsoft. Use at your own risk. Misuse may violate platform terms of service. This bot does not bypass Aternos queue limits; it only keeps the server active once it is online.

> 🔐 **Security note:** `settings.json` contains your passwords (auth password). If you fork this into a **public** repository, keep the repo private.

---

## ❤️ Credits

*   **Slobos (Discord: sloboscc)** — Original creator & idea. (The GOAT 🐐)
*   **Mr.Juice (Discord: Mr.Juice3046)** — Updates, Guide, & Maintenance.
*   **amiraref955-wq** — v3.0 Advanced Edition.

**License**: MIT License
