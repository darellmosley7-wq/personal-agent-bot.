# Personal Agent Bot

Darell's train-it-yourself bot. She starts with an empty brain. What she knows comes from the name, personality, instructions, training notes, examples, and memories added in the app. The portrait, voice controls, chat threads, and virtual computer are the original interface.

This copy runs outside Muse. `@hatch/space-sdk` is the small package in `vendor/space-sdk`: it serves the same action client, and a Bun process applies the Drizzle migrations and answers `POST /actions`. There is no model key in the repo. Replies are ranked from her training. An optional model hook stays off until you turn it on.

## Run it

You need [Bun](https://bun.sh) 1.1 or newer.

```bash
bun install
bun run typecheck
bun test
bun run build
bun run start
```

Open [http://127.0.0.1:4721](http://127.0.0.1:4721).

`bun run dev` runs the API on port 4721 and Vite on port 4722. The database is `./data/personal-agent.db`. Override the directory with `DATA_DIR` and the port with `PORT`.

`bun run fields` rewrites `vendor/space-sdk/fields.snapshot.ts` from the action schemas. The build uses the snapshot already in the repo.

## Optional model hook

The server reads the process environment. It does not load a `.env` file by itself.

```bash
export LLM_ENABLED=true
export LLM_API_KEY="paste-your-key-here"
export LLM_BASE_URL="https://api.openai.com/v1"   # optional
export LLM_MODEL="gpt-4o-mini"                     # optional
```

Leave `LLM_ENABLED` unset and she keeps answering from training and memory. The key is never written into the database or the logs. If the request fails, the reply falls back to that local answer. Names are listed in `.env.example`. Do not commit a real key.

Any OpenAI-compatible chat API works, including xAI Grok:

```bash
export LLM_ENABLED=true
export LLM_API_KEY="xai-..."
export LLM_BASE_URL="https://api.x.ai/v1"
export LLM_MODEL="grok-3"
```

When the model is on, a chat turn can call tools in several steps, then answer. The chat shows a short line for each one, such as **Searched the web** or **Read a page**, and an inline image when the browser took a screenshot. With the model off, replies stay on training and memory and do not call tools.

## Web search and page reading

These work on the Render free tier. No browser is involved.

- `web_search` reads public DuckDuckGo HTML results, then the lite page, then the instant-answer API if those are empty. Set `SEARCH_API_KEY` to use Brave (`SEARCH_API_URL`, default `https://api.search.brave.com/res/v1/web/search`) first.
- `fetch_page` downloads one public http or https page, with a 12 second timeout and a 1 MB cap. Localhost, private networks, and link-local addresses are refused, including after a redirect.

## Schedules

Open **Schedules** from the header or the sidebar. A reminder can be one time (`runAt`), every N minutes (or hours, when you ask in chat), or daily at `HH:MM`. Daily times use `America/New_York` unless you set another timezone or `TZ_DEFAULT`.

The Bun process checks about every 30 seconds. On Render's free plan the instance sleeps, so an external cron should also call the tick URL. Sign in, or send `CRON_SECRET`:

```bash
curl -X POST https://your-app.onrender.com/api/schedules/tick \
  -H "x-cron-secret: $CRON_SECRET"
```

When a task is due, the bot runs its prompt with the same tools, saves the reply in a **Reminders** chat, and stores a notification. The Android app polls `/api/notifications` and raises a local notification.

The model tools are `create_schedule`, `list_schedules`, `pause_schedule`, and `delete_schedule`.

## Browser control

Off by default (`BROWSER_ENABLED=false`), so the free tier stays inside 512 MB. With `BROWSER_ENABLED=true` and Chromium installed, the model gets `browser_open`, `browser_click`, `browser_type`, `browser_read`, and `browser_screenshot`. Screenshots are saved under the data directory and shown in the chat.

```bash
# Home PC, VPS, or any host with about 2 GB of RAM
docker build -f Dockerfile.browser -t personal-agent-bot:browser .
docker run --rm -p 4721:4721 \
  -e APP_PASSCODE="a long passphrase you keep elsewhere" \
  -e BROWSER_ENABLED=true \
  -v agent-data:/app/data personal-agent-bot:browser
```

`docker build --build-arg INSTALL_BROWSER=1` does the same thing from the main Dockerfile. Render's free plan and the $7 Starter plan are both 512 MB, which is not enough for Chromium. Use a Standard instance (2 GB) or another host, set `dockerfilePath: ./Dockerfile.browser` in `render.yaml`, and set `BROWSER_ENABLED=true`.

## Look & Listen

Tap **Look & Listen to learn** in the header. Nothing starts until the next tap.

On desktop Chrome or Edge, **Watch and listen** asks to share a screen and uses the microphone. A red **Learning…** bar stays on screen with **Stop**. Frames are sampled every few seconds, and speech is transcribed in the browser. In the Personal Agent Android app, the same button starts a foreground capture that keeps a notification up while you use other apps. The phone uploads screenshots and speech cues to `POST /api/observe`. Those rows are not training. Stop, then review the draft and save it, or delete it.

On Android Chrome, a website cannot keep watching the screen in the background. Use **Narrate the task** instead: speak or type the steps, and add screenshots from the camera roll. There is no camera preview and no silent recording.

Stop opens a review: title, steps, narration, and thumbnails. Save puts it in Train as a learned task. Delete throws the draft away. Chat can then answer “how do I …” from those steps. If `LLM_ENABLED` and `LLM_API_KEY` are set, a vision model may turn the frames into steps; otherwise the steps come from the narration and the timestamps.

## Install on Android

The native app is the one that can watch the screen while you use other apps. The APK is built from `android/`. Install steps are in [android/README.md](android/README.md).

Short version for a Samsung Galaxy S24 Ultra:

1. Copy `personal-agent.apk` onto the phone.
2. Settings → Security and privacy → Install unknown apps, and allow the app that opens the file (Files or Chrome).
3. Open the APK and install Personal Agent.
4. Open it, enter the server URL (the Render URL once it is deployed), and sign in with the passcode.
5. Tap Look & Listen. Allow notifications, the microphone if you want speech, screen share, and unrestricted battery use if Samsung asks.
6. Use other apps. The notification stays up with Pause and Stop. Open Personal Agent again and review the session before anything is saved.

Chrome can still add the site to the home screen: open the HTTPS URL, tap **Install app**, or use the Chrome menu and **Add to Home screen**. That icon does not watch the screen in the background. The service worker caches the app shell, so the screen comes back quickly. Chatting still needs the server.

## Owner passcode

Set `APP_PASSCODE` before the app is reachable from the phone. The server compares it in constant time, allows 5 tries per address, then waits 15 minutes. A correct passcode sets an httpOnly cookie for 30 days. The cookie is marked Secure when the request arrives over HTTPS (Fly and Render send `x-forwarded-proto`). Nothing in this repo is a passcode. If the variable is unset, the server stays open and prints a warning — fine on your own computer, not on the internet.

```bash
export APP_PASSCODE="a long passphrase you keep elsewhere"
```

## Deploy

One process and one SQLite file on a disk that survives restarts. `fly.toml` and `render.yaml` mount that disk at `/app/data`. This environment has no Fly or Render login, so the app was not deployed. You need your own account.

### Docker

```bash
docker build -t personal-agent-bot .
docker run --rm -p 4721:4721 \
  -e APP_PASSCODE="a long passphrase you keep elsewhere" \
  -v agent-data:/app/data personal-agent-bot
```

The image listens on port 4721 unless `PORT` is set, and stores the database in `/app/data`.

### Fly.io

You need a [Fly.io](https://fly.io) account and the `fly` CLI logged in (`fly auth login`). Pick an app name that is free, or change `app` in `fly.toml`.

```bash
fly apps create darell-personal-agent
fly volumes create agent_data --size 1 --region iad
fly secrets set APP_PASSCODE="a long passphrase you keep elsewhere"
fly deploy
```

`fly.toml` forces HTTPS, checks `/health`, and mounts `agent_data` at `/app/data`. The URL is `https://darell-personal-agent.fly.dev` once the name is yours. If the name is taken, change `app` in `fly.toml` and create that app instead.

### Render

You need a Render account. New → Blueprint, and point it at this repo (it reads `render.yaml`). Render asks for `APP_PASSCODE` because that env var is `sync: false`. The blueprint uses the **free** plan: no persistent disk. `DATA_DIR` is `/app/data`, which the container creates at startup, and the server listens on Render's `PORT` (4721 if that variable is unset). `/health` is the health check.

`BROWSER_ENABLED` is `false` in the blueprint. Leave it that way on the free plan. The tick route is how reminders survive sleep: set `CRON_SECRET` in the Render dashboard and ping `POST /api/schedules/tick` from any cron you already have. See **Browser control** above before pointing `dockerfilePath` at `Dockerfile.browser`.

The free plan has no persistent disk, so her memory, training, and chats reset on restart or redeploy. Upgrading means setting `plan: starter` in `render.yaml` and adding a disk mounted at `/app/data`:

```yaml
    plan: starter
    disk:
      name: agent-data
      mountPath: /app/data
      sizeGB: 1
```

### Vercel

This is a long-running server with a SQLite file. A Vercel function will not keep that file. Use Fly, Render, or any machine that can run the Docker image.

## What changed from the Muse space

The client (`client/src/App.tsx`, `theme.css`, the four avatar portraits), the action handlers (`server/src/actions.ts`), the schema, and the four SQL migrations are the original files. The replacements are:

| Piece | Where it lives now |
| --- | --- |
| `createActionClient`, `SafeAreaTopScrim`, `spaceQueryClient` | `vendor/space-sdk` |
| Input length limits the Muse macro used to inline | `vendor/space-sdk/fields.snapshot.ts` |
| SQLite, migrations, `POST /actions` | `server/src/db.ts`, `server/src/http.ts` |
| Replies when no model is configured | `server/src/inference.ts` |
| JavaScript runner | `server/src/privileged.ts` (QuickJS, not a host Bun process) |

Two migration timestamps in `drizzle/meta/_journal.json` were identical, so Drizzle would skip `0002_bot_tables` and `0004_virtual_computer`. They are now strictly increasing. `server/tsconfig.json` sets `rootDir` to the repo so the local SDK typechecks. `client/src/main.tsx` marks the error-boundary `state` and `render` with `override`, which this TypeScript config requires.

The virtual terminal only looks up names in `vc_files`. The code runner has no `process`, filesystem, or network, an 8 MB cap, and a 5-second interrupt. Chat text is rendered as text. SQL goes through Drizzle parameters. The browser cannot choose a message role. Responses send a content security policy and a 2 MB body cap.

## Limits

- One database, no accounts.
- Speech and spoken replies need the browser's speech APIs. Her default style is the device's closest smooth, low female English voice, not a recording of a real person.
- The portrait is the original generated character shipped with the app.
- Without `LLM_ENABLED`, she will not invent facts, and she only saves a memory from chat for a clear "my name is…" or "remember that…". With the hook on, extraction is the model's.
