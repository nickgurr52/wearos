# Wear Messenger

A messenger for Wear OS (built for the Galaxy Watch 6), backed by one or two replicated JSON servers.

```
app/      Wear OS app (Kotlin, Compose for Wear OS, dark theme)
server/   Node.js server (no dependencies), runs in Docker, stores everything in data/db.json
```

## Servers

Each server is a full copy. Servers pull each other's changes every 3 seconds, and right away after
every write. The watch talks to whichever server answers. If one goes down, the watch switches to the
other. When the first one comes back, it catches up automatically.

### Two machines (production)

On **each** machine:

```bash
cd server
cp .env.example .env      # PEERS = the other machine's URL, SYNC_KEY = same secret on both
docker compose up -d --build
```

### Both on one PC (testing failover)

```bash
cd server
docker compose -f docker-compose.pair.yml up -d --build      # :8080 and :8081
docker compose -f docker-compose.pair.yml stop messenger-a   # the watch switches to :8081
docker compose -f docker-compose.pair.yml start messenger-a  # a catches up
```

### Single server

Run `docker compose up -d --build` without `.env`. Replication is off.

Check status at `GET /health`, which returns the server id and whether its peer is reachable.

### How replication works
- Each server numbers its own changes. A peer asks for everything after the last number it has seen
  (`/internal/changes?since=N`, protected by `SYNC_KEY`). Merging is idempotent: a change that arrives
  twice changes nothing.
- Chat ids come from the two member names, and message ids are unique, so both servers can create them
  independently without clashes.
- Sign-in tokens are signed with `SYNC_KEY`, so a token from server A also works on B. Logout is
  replicated too.
- The watch sends every message to **both** servers at once and shows it as sent when the first one
  accepts it. The watch creates each message id, so the servers store it once, and they settle on the
  earlier timestamp. A message survives even if one server dies right after accepting it.
- New accounts need both servers online, so two people can't get the same name while the servers
  can't reach each other. If it still happens, the earlier registration wins on both.
- If a server doesn't have your account yet, it answers 503 and the watch uses the other server.
  A server without peers signs you out instead.
- Keep both servers' clocks synced (NTP). Message order uses server timestamps.

### Security
- **LAN or VPN only** (e.g. Tailscale). The app talks plain HTTP, and sync traffic includes password
  hashes. Don't expose port 8080 to the internet without putting HTTPS in front first.
- The server refuses to start with the example `SYNC_KEY` or one shorter than 16 characters. The pair setup listens on localhost only,
  because its test key is public.
- Passwords: at least 8 characters for new accounts. After 5 wrong passwords, a name is locked for
  1 minute (per server).
- Sessions expire after 30 days. Then the watch shows the login screen again.

### Tests

```bash
cd server
npm test
```

Starts two servers on free ports and checks replication: same token on both, one copy of a message sent
to both servers, catch-up after an outage, no endless sync loop, logout on both, name conflicts, login
lockout, and that a malformed request can't stop the server.

### API

| Method | Path | Body | Notes |
|---|---|---|---|
| POST | `/api/auth` | `{username, password, create?}` | Signs in. An unknown name gives 404 unless `create: true`, then it registers. Returns `{token, username, created}` |
| POST | `/api/logout` | | |
| GET | `/api/users?q=` | | Other users (search) |
| GET | `/api/dialogs` | | `[{id, peer, last, unread, updatedAt}]`, newest first |
| POST | `/api/dialogs` | `{peer}` | Opens or creates a 1:1 dialog |
| GET | `/api/dialogs/:id/messages?cursor=C` | | New messages since cursor + next `cursor`. Marks the chat as read |
| POST | `/api/dialogs/:id/messages` | `{id?, text}` | Sends a message (`id` from the client makes retries safe) |

All `/api/*` endpoints except `/api/auth` need `Authorization: Bearer <token>`.

## Website

Each server also serves a website for users on port **8090**. Port 8080 stays for the watch app.
Open `http://<server>:8090`:

- Sign in, or create an account (it asks first, like the watch)
- Chat list with unread counts, the conversation, and **New chat** with search
- Messages show at once with a dashed edge until the server confirms them. A failed one has **Retry**
  and **Delete**, and stays with its chat, also after a reload
- A half-written message stays with its chat; signing out clears it
- Links are clickable, and the tab title shows the number of unread messages
- Works on a phone too (one pane at a time)

The pair setup serves it on `127.0.0.1:8090` and `:8091`. The website uses the same accounts and chats
as the watch, and talks only to the server it was opened from (no failover in the browser).
Set `WEB_PORT=0` to turn it off. Files: `server/public/`.

## Watch app

1. Open this folder (`wearos`) in Android Studio and let Gradle sync.
2. Set the servers in `gradle.properties` → `messenger.serverUrls` (comma-separated):
   - Wear OS emulator + `docker-compose.pair.yml`: `http://10.0.2.2:8080,http://10.0.2.2:8081` (the default)
   - Real watch: the servers' LAN or VPN addresses. Put the watch on the same Wi-Fi.

   You can also change them on the watch: on the login screen, tap **Servers** (`http://` is optional).
3. Run on the emulator, or on the watch over Wi-Fi debugging
   (Watch: Settings → Developer options → ADB debugging + Wireless debugging, then pair from Android Studio's Device Manager).

### Screens
- **Login**: name (voice or keyboard) and password. For an unknown name, the watch asks before
  creating an account, so a typo doesn't make a new one.
- **Chats**: chats first, unread ones in bold with a count. "Using backup server" appears when the
  first server is down. **Log out** asks for confirmation.
- **New chat**: lists users (search by voice or keyboard).
- **Dialogue**: message bubbles. **Reply** opens the system input (voice, keyboard, emoji). Sent
  messages appear at once, with a dashed edge until a server confirms them. A failed one vibrates and
  shows "tap to retry".
- **Accessibility**: TalkBack reads the sender of each message, unread counts and field labels, and
  announces errors and new incoming messages.

The chat refreshes every 2.5 s and the chat list every 5 s, only while the screen is on.
