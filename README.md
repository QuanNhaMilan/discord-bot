# Discord Media Relay & Embed Utility Bot

A modular `discord.py` bot designed for community archiving, clean multi-link
embedding, self-serve role management, and automated embed reliability.

---

## Project Structure

```text
your-project/
├── main.py                  # Entrypoint, dotenv loading, 429 rate-limit backoff loop
├── requirements.txt
├── bot/
│   ├── __init__.py
│   ├── client.py            # Gateway event routing, !relay, !roles, batch link handling, /prune
│   ├── config.py            # Intents, role menus, regexes, embed-fallback constants
│   ├── emoji_tags.py        # !t emoji subscription pings & nickname opt-out parsing
│   ├── media_services.py    # Cloudflare Worker KV media upload, gallery proxy, TikTok fallback
│   ├── roles_ui.py          # Persistent !roles button menu & multi-select dropdowns
│   ├── suppression.py       # SuppressionToken lifecycle for guaranteed embed suppression
│   ├── tweet_archive.py     # Dead-tweet KV archive fallback & automatic/manual pruning
│   └── utils.py             # Link extraction, domain rewriting, embed/Component V2 inspection
├── worker/
│   ├── index.js             # Cloudflare Worker edge backend (KV storage, OpenGraph embeds)
│   └── wrangler.example.toml
└── userscript/
    └── x-tweet-archiver.user.js  # Browser userscript for on-demand tweet archiving
```
## Features

### 1. Reply-to-Relay Archiving (`!relay` / `@Bot relay`)
- Reply to any message with `!relay` (or mention the bot + `relay`) to forward it into a read-only archive channel or thread (`TARGET_THREAD_ID`).
- Includes a clickable **`➡️ [Jump to original message]`** link, preserves mentions without sending push notifications (`silent=True`), and reacts with ✅ on success.
- **Smart Attachment Handling:** Directly re-uploads up to 10 files within the server's file size limit. Overflow or oversized attachments (up to 25 MB) are automatically uploaded to the Cloudflare Worker KV backend (`MEDIA_WORKER_URL`) and linked inline—preserving spoiler tags and falling back cleanly on HTTP `413`.
- Carries over `!t` emoji-matched member pings into the relayed message.

### 2. Batch Link Embedding & Link Picking (`2+` links, `!1`, `!2`, ...)
- Messages containing **2 or more URLs** automatically have their original embeds suppressed and are re-posted as compact indexed links (`[[1]](url) [[2]](url) ...`) using embed-friendly domains:
  - Twitter/X → `fixvx.com`
  - TikTok → `tnktok.com`
  - Instagram → `toinstagram.com`
  - Reddit → `vxreddit.com`
  - Safebooru gallery posts → proxied into custom embed cards via Cloudflare Worker KV
- **Single-Link Pick (`!1`, `!2`, ...):** Reply to any multi-link message with `!N` (e.g. `!2 check this out!`) to re-embed just that link while honoring original spoilers and spoiler-role protections.
- **Opt-out (`!u`):** Include `!u` anywhere in a message to skip batch rewriting and embed suppression.

### 3. Automatic Embed Reliability & Dead-Tweet Archiving
- **TikTok Restricted-Embed Fallback:** Probes `tnktok.com` links via HTTP (`Discordbot` User-Agent) and inspects rendered Discord embeds; if a video is blocked or age-gated, the bot edits its reply in-place to swap `tnktok.com` → `kktiktok.com`.
- **Dead-Tweet Archive Fallback:** Watches bot replies, single fixer links, unhandled raw `x.com`/`twitter.com` links, and companion embed-bot (`Keto`) replies—supporting both legacy Discord Embeds and **Components V2**. If a tweet is deleted/suspended and an archive exists at `{MEDIA_WORKER_URL}/t/{tweet_id}`, it automatically swaps in or replies with the archived copy.
- **Auto-Pruning & `/prune`:** When a tweet embeds live without issues in `ARCHIVE_PRUNE_GUILD_ID` (outside `!test` mode), redundant KV backups are pruned automatically via `DELETE /t/{tweet_id}`. Authorized members (`PRUNE_ROLE_ID`) can also run `/prune <link>` for immediate cleanup.

### 4. Spoiler-Role Protection (`BLUR_ROLE_ID`)
- When a message mentions the configured spoiler/blur role and contains unspoilered social links, the bot wraps the fixed links in `||...||`, suppresses original embeds, and removes unspoilered companion-bot replies.

### 5. Guaranteed Embed Suppression (`SuppressionToken`)
- Runs cacheless (`max_messages=None`) paired with `on_raw_message_edit` and staged verification checks (`1.0s`, `2.5s`, `5.0s`, `10.0s`) under per-message `asyncio.Lock`s so Discord cannot asynchronously re-render suppressed embeds.

### 6. Persistent Role Menus (`!roles`) & Emoji Tag Pings (`!t`)
- **`!roles`** posts a persistent button menu (`Games`, `Topics & Media`, `Music`, `Info`) with ephemeral multi-select dropdowns that survive bot restarts.
- **`!t <emojis>`** notifies members holding matching role IDs (appended cleanly to batch replies or `!relay` posts), skipping the author, already-`@mentioned` users/roles, and members with nickname opt-out brackets such as `Alex [-🎬📷]`.

### 7. Safe Testing Mode (`!test`)
- Prefixing any command or message with `!test` sends silent replies (`silent=True`), disables live user pings (`AllowedMentions.none()`), allows self-matching on `!t`, and skips automatic KV archive pruning.

### 8. Cloudflare Worker Edge Backend (`worker/index.js`)
- Stores media uploads (`/img/<key>`), gallery embed cards (`/e/<id>`), and tweet archives (`/t/<id>`) in Cloudflare KV with a 90-day TTL.
- Uses crawler vs. browser content negotiation (`Discordbot`, `Twitterbot`, etc. receive OpenGraph/Twitter meta tags; browsers receive a clean HTML archive view or gallery redirect).
- Supports optional `API_TOKEN` Bearer authentication on all mutating (`POST` / `DELETE`) endpoints.

### 9. X/Twitter Companion Userscript (`userscript/x-tweet-archiver.user.js`)
- Injects a `📋` archive button onto tweets (and optionally auto-archives on bookmark) to upload media & captions to Cloudflare KV.
- Syncs button state (`✅` ↔ `📋`) via `HEAD /t/<id>` whenever the Discord bot automatically prunes a live-embedded backup or `/prune` is run.
- Scrapes `/i/lists/<id>/members` and tracks list add/remove actions to highlight list members' avatars with a green ring across timelines.

---

## Setup & Installation

### 1. Prerequisites
- **Python 3.10+**
- A Discord application in the [Discord Developer Portal](https://discord.com/developers/applications) with **Server Members Intent** and **Message Content Intent** enabled.
- Required bot permissions: `View Channels`, `Send Messages`, `Send Messages in Threads`, `Manage Messages`, `Read Message History`, `Add Reactions`, `Attach Files`.

### 2. Install Dependencies
```bash
pip install -r requirements.txt
```

### 3. Configure `.env` and `roles.json`
Copy the example templates (both `.env` and `roles.json` are gitignored so no private IDs or endpoints are committed):

```bash
cp .env.example .env
cp roles.example.json roles.json
```

Fill in `.env` with your bot token, channel/role/server IDs, and `MEDIA_WORKER_URL` (plus optional `MEDIA_WORKER_TOKEN`), then update `roles.json` with your server's role IDs.

### 4. Deploy the Cloudflare Worker (Optional)
```bash
cd worker
cp wrangler.example.toml wrangler.toml
# Fill in your KV namespace ID in wrangler.toml, then:
npx wrangler secret put API_TOKEN
npx wrangler deploy
```

### 5. Run the Bot
```bash
python main.py
```

`main.py` automatically handles Discord HTTP `429` login rate limits with exponential backoff (30s up to 5 minutes).
