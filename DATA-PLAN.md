# Data Plan

## Context provenance
- `Create me a personal agent bot that i can use in my phone outside this app` (verbatim user request; the artifact is the phone surface — a mobile-first chat UI inside Muse)
- `No create me a new bot like grok bot and ill train it myself` (verbatim user clarification; defines the product: a NEW, separate bot the user personally trains — not a clone of the assistant, no imported memory or history)
- No external context applied beyond the verbatim request; the bot starts blank and everything it knows comes from the user typing it in.

## Tested sources
### ctx.inference.complete (in-space model inference)
**Used by**: `chat` action — generates the bot's replies using the bot's saved personality + training notes as the system prompt
**Test command**: `bun /opt/muse/assets/spaces/ts-runtime/dist/probe-ctx.js < /tmp/probe-inference5.ts` with `ctx.inference.complete("Say hello and tell me your name.", { system: "You are a test bot named Sparky...", schema: z.object({ reply: z.string() }) })`
**Sample output**: `{"reply":"Hello, I'm Sparky."}` — inference honors the system-prompt persona, confirming the train-by-instructions model works
**Processing**: server builds the system prompt from the bot profile (name, personality, style) + all saved training notes + saved Q&A examples; recent chat history (last ~20 messages) is folded into the prompt; the reply is parsed via a Zod `{ reply: string }` schema and both sides of the exchange are persisted

## Web-search sources
None — no external web data is used.

## Agent-task sources
None.

## Long-term data behavior
- **Refresh policy**: No scheduled refresh; all data is user-entered and read live from the artifact DB on open.
- **Growth**: One bot profile row (singleton), training notes and Q&A examples grow as the user adds them (each deletable/editable), chat messages accumulate per conversation (clear-history action provided).
- **Ordering**: Training items newest-first in the Train tab; chat messages chronological, oldest at top.
- **Time semantics**: Message timestamps are creation instants rendered viewer-local.

## Fixes (2026-11-28, "I cant see her in the video and she should sounds like meagan fox")
- **Video invisibility — root cause found in the probe capture**: FaceAvatar's root hardcodes `relative`, and VideoView passed `absolute inset-0`; in Tailwind v4's cascade `relative` wins, so the face box collapsed to zero height (all children are absolutely positioned) and the video screen rendered dark/empty while the small fixed-size avatars elsewhere worked. Fix: VideoView now wraps the face in an `absolute inset-0` div and gives FaceAvatar `h-full w-full`, with the portrait crop shifted to `50% 20%` so her face stays framed full-screen.
- **Voice**: her replies speak through the device's `speechSynthesis`. Two defects fixed: (1) `getVoices()` is often empty until `voiceschanged` fires, so early replies silently used the device default voice — the client now primes/caches the voice list at app load and `speakText` waits briefly for it before speaking; (2) auto-pick now ranks voices (named female English voices first, US English and Google voices ahead, known male voice names excluded). Default style remains "Sultry & Low" — smooth, low, confident female voice in Megan Fox's style (an original device voice, not a recording/clone) — deepened to pitch 0.75 / rate 0.90. The My Bot → Her voice section names the style and lets the owner pick a specific voice and test it.
- **Bot self-knowledge**: the chat system prompt now tells her she has a face (the portrait), a voice, and a full-screen 📹 Video tab, that she cannot see the owner, and to point the owner to the Video tab if they say they can't see her — replacing the earlier behavior where she told the owner she was "just text" with "no avatar, no video."

## Fixes (2026-11-28, "Now the app crashed please fix it")
- **Diagnosis**: The evidence bundle's fresh capture rendered cleanly (no console errors, all actions verified working against a copy of the user's data: getBot, listThreads, listMessages, chat), so the crash was phone-side, not data- or server-side. Root cause: `FaceAvatar` stacked all four 1120×2240 portraits (~10 MB decoded each) as permanent full-size layers in every instance — header, every chat bubble, voice view, and the full-screen video view the user had just started using — each under an infinite transform animation. On a phone webview that stack of huge animated layers can get the renderer killed, which presents as the app crashing; desktop audit hardware never reproduces it.
- **Fixes**: (1) `FaceAvatar` now renders only the current frame, keeping the outgoing frame beneath it for a 120 ms crossfade (`.avatar-fade` in theme.css) and unmounting it right after — at most two layers, one at rest. (2) The four portraits were downscaled 1120×2240 → 880×1760 and re-encoded at WebP quality 82 (~400 KB → ~100 KB each). (3) `main.tsx` gained a root error boundary: any unexpected render error now shows a "Restart her" recovery screen (all data is server-side, so a reload loses nothing) instead of a blank dead page.

## Imagery
- Her face: four pixel-aligned portraits of the same original fictional woman (long dark hair, teal-blue eyes — an original character in the style the user asked for, not a real person), generated at build time with `media.generate_image` into `client/src/assets/`: `avatar-neutral.webp` (calm, mouth closed), `avatar-talk.webp` (mouth open mid-speech), `avatar-smile.webp` (warm smile), `avatar-blink.webp` (eyes closed). The talk/smile/blink frames were generated as edits of the neutral frame so framing and identity stay identical; the client crossfades between them for lip movement and blinking, over a slow CSS sway/nod motion. Regenerated 2026-11-28 in a lifelike realistic style at the user's request ("make her look and move more realistic in video chat"), replacing the earlier illustrated frames.
- The bot profile also keeps a user-picked emoji avatar and color, set in the UI.

## Rejected approaches
- **Tried**: Seeding the bot with the user's existing memory/context from the parent conversation
  **Why rejected**: The user explicitly asked for a NEW bot he will train himself; importing his history would contradict the request. The bot starts with a blank brain.
- **Tried**: A standalone external app / Telegram / WhatsApp bot
  **Why rejected**: Not buildable as a web artifact; the deliverable here is the trainable bot itself, usable on the phone through this page.
