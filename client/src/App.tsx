import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { LearnedTaskList, LookListen, LookListenButton, PendingObservationBanner } from "./look-listen";
import { InstallAppButton } from "./pwa";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import { api, type ApiResponse } from "./api";
import type { Actions } from "../../server/src/actions";

const FIELDS = actionFields<typeof Actions>();

type BotData = ApiResponse<typeof api, "getBot">;
type Profile = BotData["profile"];
type Thread = ApiResponse<typeof api, "listThreads">["threads"][number];
type Message = ApiResponse<typeof api, "listMessages">["messages"][number];
type VcFile = ApiResponse<typeof api, "listFiles">["files"][number];

const AVATARS = ["🤖", "🦊", "🐺", "🐶", "🐱", "🦉", "👾", "🎧", "⚡", "🔥", "🌙", "⭐", "🐲", "🛠️", "💬", "🚀"];
const COLORS = ["#a3e635", "#38bdf8", "#fbbf24", "#fb7185", "#c084fc", "#34d399", "#f97316", "#e2e8f0"];
const STYLES = [
  { value: "friendly", label: "Friendly" },
  { value: "funny", label: "Funny" },
  { value: "serious", label: "Serious" },
  { value: "chill", label: "Chill" },
  { value: "smart", label: "Smart" },
  { value: "custom", label: "My own words" },
] as const;

/* --------------------------------- voice --------------------------------- */

export type VoiceSettings = {
  style: string;
  voiceURI: string;
  rate: number;
  pitch: number;
  autoRead: boolean;
};

const VOICE_STYLES = [
  { value: "sultry", label: "Sultry & Low", desc: "Low, smooth, confident — in Megan Fox's style, her default", pitch: 0.75, rate: 0.9 },
  { value: "smooth", label: "Smooth & Warm", desc: "Soft, relaxed, easy to listen to", pitch: 0.95, rate: 0.97 },
  { value: "bright", label: "Bright & Upbeat", desc: "Lighter and quicker", pitch: 1.15, rate: 1.05 },
  { value: "custom", label: "Custom", desc: "Set your own speed and pitch below", pitch: 1, rate: 1 },
] as const;

const DEFAULT_VOICE: VoiceSettings = { style: "sultry", voiceURI: "", rate: 0.9, pitch: 0.75, autoRead: false };

const FEMALE_HINTS = [
  "samantha", "victoria", "karen", "moira", "tessa", "fiona", "zira", "jenny",
  "aria", "emma", "joanna", "salli", "kimberly", "kendra", "ivy", "amy",
  "nicole", "raveena", "aditi", "yuna", "kyoko", "female", "woman",
  "michelle", "susan", "catherine", "linda", "heather", "allison", "ava",
  "serena", "kate", "stephanie", "ana", "zira", "google us english",
];

/** Known male voice names — never auto-pick one of these for her. */
const MALE_HINTS = [
  "david", "daniel", "alex", "fred", "george", "james", "mark", "michael",
  "paul", "richard", "thomas", "christopher", "guy", "junior", "ralph",
];

/** Rank a device voice for her: named female English voices first, US English
 *  and Google voices ahead of the pack, known male voices pushed to the back. */
function scoreVoice(v: SpeechSynthesisVoice): number {
  const name = v.name.toLowerCase();
  const lang = v.lang.toLowerCase().replace("_", "-");
  if (!lang.startsWith("en")) return -1;
  let score = 10;
  if (FEMALE_HINTS.some((h) => name.includes(h))) score += 100;
  if (name.includes("google")) score += 25;
  if (lang === "en-us") score += 30;
  if (MALE_HINTS.some((h) => name.includes(h))) score -= 200;
  return score;
}

function pickFemaleVoice(voices: SpeechSynthesisVoice[], uri: string): SpeechSynthesisVoice | undefined {
  if (uri) {
    const chosen = voices.find((v) => v.voiceURI === uri);
    if (chosen) return chosen;
  }
  const ranked = voices
    .map((v) => ({ v, score: scoreVoice(v) }))
    .filter((r) => r.score >= 0)
    .sort((a, b) => b.score - a.score);
  return ranked[0]?.v;
}

function femaleVoiceOptions(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice[] {
  return voices
    .filter(
      (v) => v.lang.toLowerCase().startsWith("en") && FEMALE_HINTS.some((h) => v.name.toLowerCase().includes(h)),
    )
    .sort((a, b) => scoreVoice(b) - scoreVoice(a));
}

/** Device voices load asynchronously — on many phones getVoices() is empty
 *  until "voiceschanged" fires, and speaking before that silently falls back
 *  to the device default voice (often male or robotic). Cache the list as
 *  soon as it arrives so her female voice is picked from the very first reply. */
let voicesCache: SpeechSynthesisVoice[] = [];
let voicesPrimed = false;

function primeVoices() {
  if (!("speechSynthesis" in window) || voicesPrimed) return;
  voicesPrimed = true;
  const load = () => {
    const v = window.speechSynthesis.getVoices();
    if (v.length > 0) voicesCache = v;
  };
  load();
  window.speechSynthesis.addEventListener("voiceschanged", load);
}

function getVoicesNow(): SpeechSynthesisVoice[] {
  if (!("speechSynthesis" in window)) return [];
  const v = window.speechSynthesis.getVoices();
  return v.length > 0 ? v : voicesCache;
}

function speakText(text: string, s: VoiceSettings, onEnd?: () => void) {
  if (!("speechSynthesis" in window)) {
    onEnd?.();
    return;
  }
  primeVoices();
  const synth = window.speechSynthesis;
  const doSpeak = () => {
    synth.cancel();
    const u = new SpeechSynthesisUtterance(text.slice(0, 1200));
    const voice = pickFemaleVoice(getVoicesNow(), s.voiceURI);
    if (voice) u.voice = voice;
    u.pitch = s.pitch;
    u.rate = s.rate;
    if (onEnd) {
      u.onend = onEnd;
      u.onerror = onEnd;
    }
    synth.speak(u);
  };
  if (getVoicesNow().length === 0) {
    // Wait briefly for the voice list so she doesn't open her mouth with the
    // wrong (default) voice; speak anyway if it never arrives.
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      synth.removeEventListener("voiceschanged", finish);
      doSpeak();
    };
    synth.addEventListener("voiceschanged", finish);
    setTimeout(finish, 700);
  } else {
    doSpeak();
  }
}

function stopSpeaking() {
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();
}

/* ------------------------------ misc helpers ------------------------------ */

function timeLabel(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function downloadTextFile(name: string, text: string, type = "text/plain") {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function chunkText(text: string): string[] {
  const chunks: string[] = [];
  for (const para of text.split(/\n\s*\n/)) {
    const p = para.trim();
    if (!p) continue;
    if (p.length <= 1500) chunks.push(p);
    else for (let i = 0; i < p.length; i += 1500) chunks.push(p.slice(i, i + 1500));
  }
  return chunks.slice(0, 100);
}

type RecognitionLike = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  start: () => void;
  stop: () => void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
};

function recognitionCtor(): (new () => RecognitionLike) | undefined {
  const w = window as unknown as {
    SpeechRecognition?: new () => RecognitionLike;
    webkitSpeechRecognition?: new () => RecognitionLike;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

import avatarNeutral from "./assets/avatar-neutral.webp";
import avatarTalk from "./assets/avatar-talk.webp";
import avatarSmile from "./assets/avatar-smile.webp";
import avatarBlink from "./assets/avatar-blink.webp";

/* ------------------------------ face avatar ------------------------------- */

/** Mouth shapes she cycles through while talking, at uneven intervals, so
 *  her lips move like speech instead of a metronome. */
const TALK_CYCLE = [avatarNeutral, avatarTalk, avatarNeutral, avatarTalk, avatarTalk, avatarNeutral];

/** Her face: four pixel-aligned portraits of the same woman (neutral,
 *  mid-speech, smile, eyes-closed blink), wrapped in a slow continuous
 *  sway — she blinks every few seconds, her mouth moves irregularly while
 *  she talks, and idle she rests in a warm smile.
 *
 *  Only the current frame is rendered, with the previous frame kept under
 *  it for a brief crossfade. An earlier version stacked all four portraits
 *  as permanent full-size layers in every instance (header, every chat
 *  bubble, the full-screen video view); on a phone that stack of huge
 *  animated image layers could get the webview renderer killed — the app
 *  "crashing" — so the layer count stays at two, briefly, and one at rest. */
function FaceAvatar({
  speaking,
  className,
  imgClassName,
}: {
  speaking: boolean;
  className?: string;
  imgClassName?: string;
}) {
  const [frameIdx, setFrameIdx] = useState(0);
  const [blinking, setBlinking] = useState(false);

  // Irregular mouth movement while she talks.
  useEffect(() => {
    if (!speaking) {
      setFrameIdx(0);
      return;
    }
    let i = 0;
    let timer: ReturnType<typeof setTimeout>;
    const step = () => {
      i = (i + 1) % TALK_CYCLE.length;
      setFrameIdx(i);
      timer = setTimeout(step, 110 + Math.random() * 140);
    };
    timer = setTimeout(step, 130);
    return () => clearTimeout(timer);
  }, [speaking]);

  // A natural blink every 2.5–5 seconds, eyes closed for a beat.
  useEffect(() => {
    let closed: ReturnType<typeof setTimeout>;
    let next: ReturnType<typeof setTimeout>;
    const schedule = () => {
      next = setTimeout(() => {
        setBlinking(true);
        closed = setTimeout(() => {
          setBlinking(false);
          schedule();
        }, 160);
      }, 2500 + Math.random() * 2500);
    };
    schedule();
    return () => {
      clearTimeout(closed);
      clearTimeout(next);
    };
  }, []);

  const base = speaking ? (TALK_CYCLE[frameIdx] ?? avatarNeutral) : avatarSmile;
  const current = blinking ? avatarBlink : base;

  // Crossfade: the incoming frame fades in over the outgoing one, which is
  // unmounted as soon as the fade lands — never more than two layers.
  const [shown, setShown] = useState(current);
  const [under, setUnder] = useState<string | null>(null);
  useEffect(() => {
    if (current === shown) return;
    setUnder(shown);
    setShown(current);
    const t = setTimeout(() => setUnder(null), 140);
    return () => clearTimeout(t);
  }, [current, shown]);

  return (
    <div className={`relative overflow-hidden ${className ?? ""}`}>
      <div className={`h-full w-full ${speaking ? "avatar-talkmove" : "avatar-sway"}`}>
        {under && under !== shown && (
          <img
            src={under}
            alt=""
            aria-hidden="true"
            className={`absolute inset-0 h-full w-full object-cover ${imgClassName ?? "object-[50%_18%]"}`}
            draggable={false}
            decoding="async"
          />
        )}
        <img
          key={shown}
          src={shown}
          alt=""
          className={`avatar-fade absolute inset-0 h-full w-full object-cover ${imgClassName ?? "object-[50%_18%]"}`}
          draggable={false}
          decoding="async"
        />
      </div>
    </div>
  );
}

/** Chat engine shared by the voice and video faces: send, speak, listen. */
function useFaceChat(threadId: number | null, voice: VoiceSettings) {
  const queryClient = useQueryClient();
  const [speaking, setSpeaking] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [listening, setListening] = useState(false);
  const [lastUser, setLastUser] = useState("");
  const [lastReply, setLastReply] = useState("");
  const [error, setError] = useState("");
  const recognitionRef = useRef<RecognitionLike | null>(null);
  const simTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const speak = (text: string) => {
    setSpeaking(true);
    if ("speechSynthesis" in window && getVoicesNow().length > 0) {
      speakText(text, voice, () => setSpeaking(false));
    } else if ("speechSynthesis" in window) {
      // Voices may still be loading; try anyway, with a timed fallback.
      speakText(text, voice, () => setSpeaking(false));
      const ms = Math.min(12000, Math.max(1500, text.split(/\s+/).length * 380));
      simTimer.current = setTimeout(() => setSpeaking(false), ms);
    } else {
      const ms = Math.min(12000, Math.max(1500, text.split(/\s+/).length * 380));
      simTimer.current = setTimeout(() => setSpeaking(false), ms);
    }
  };

  useEffect(
    () => () => {
      if (simTimer.current) clearTimeout(simTimer.current);
      stopSpeaking();
    },
    [],
  );

  const send = useMutation({
    mutationFn: (text: string) => api.chat({ threadId: threadId ?? 0, message: text }),
    onSuccess: (data) => {
      setThinking(false);
      setLastReply(data.botMessage.content);
      void queryClient.invalidateQueries({ queryKey: ["messages", threadId] });
      void queryClient.invalidateQueries({ queryKey: ["threads"] });
      void queryClient.invalidateQueries({ queryKey: ["bot"] });
      void queryClient.invalidateQueries({ queryKey: ["files"] });
      void queryClient.invalidateQueries({ queryKey: ["memories"] });
      speak(data.botMessage.content);
    },
    onError: (e) => {
      setThinking(false);
      setError(e instanceof Error ? e.message : "She couldn't answer just then.");
    },
  });

  const say = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || threadId == null) return;
    setError("");
    stopSpeaking();
    setSpeaking(false);
    setLastUser(trimmed);
    setThinking(true);
    send.mutate(trimmed);
  };

  const listen = () => {
    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }
    const Ctor = recognitionCtor();
    if (!Ctor) {
      setError("Voice input isn't available in this browser — use the keyboard button to type.");
      return;
    }
    const rec = new Ctor();
    rec.lang = "en-US";
    rec.interimResults = false;
    rec.continuous = false;
    rec.onresult = (e) => {
      const last = e.results[e.results.length - 1];
      const alt = last?.[0];
      if (alt) say(alt.transcript);
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  };

  return { speaking, thinking, listening, lastUser, lastReply, error, say, listen };
}

/* ------------------------------- voice view -------------------------------- */

function VoiceView({
  profile,
  voice,
  threadId,
}: {
  profile: Profile;
  voice: VoiceSettings;
  threadId: number | null;
}) {
  const face = useFaceChat(threadId, voice);
  const [typed, setTyped] = useState("");
  const status = face.listening
    ? "Listening…"
    : face.thinking
      ? "Thinking…"
      : face.speaking
        ? `${profile.name} is talking`
        : `Tap the mic and talk to ${profile.name}`;

  return (
    <div className="flex flex-col items-center px-4 pt-8 pb-4">
      <FaceAvatar
        speaking={face.speaking}
        className="h-44 w-44 rounded-full shadow-2xl ring-4 ring-[var(--accent)]"
      />
      <h2 className="font-display mt-4 text-2xl font-bold text-[var(--text)]">{profile.name}</h2>
      <p className="mt-1 text-sm text-[var(--dim)]" role="status">
        {status}
      </p>

      {(face.lastUser || face.lastReply) && (
        <div className="mt-5 w-full max-w-md rounded-3xl bg-[var(--surface)] px-5 py-4 shadow-sm">
          {face.lastUser && (
            <p className="text-sm text-[var(--dim)]">
              <span className="font-semibold text-[var(--text)]">You: </span>
              {face.lastUser}
            </p>
          )}
          {face.lastReply && (
            <p className="mt-1.5 text-[15px] leading-relaxed text-[var(--text)]">
              <span className="font-semibold">{profile.name}: </span>
              {face.lastReply}
            </p>
          )}
        </div>
      )}
      {face.error && <p className="mt-3 max-w-md text-center text-sm text-[var(--coral)]">{face.error}</p>}

      <button
        type="button"
        onClick={face.listen}
        aria-label={face.listening ? "Stop listening" : `Talk to ${profile.name}`}
        aria-pressed={face.listening}
        className={`mt-7 flex h-20 w-20 items-center justify-center rounded-full text-3xl shadow-xl ${
          face.listening ? "animate-pulse bg-[var(--coral)]" : "bg-[var(--accent)]"
        }`}
      >
        🎙️
      </button>
      <p className="mt-2 text-xs text-[var(--dim)]">{face.listening ? "Tap to stop" : "Tap to talk"}</p>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          face.say(typed);
          setTyped("");
        }}
        className="mt-6 flex w-full max-w-md gap-2"
      >
        <label htmlFor="voice-type" className="sr-only">Type instead of talking</label>
        <input
          id="voice-type"
          {...FIELDS.chat.message}
          type="text"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          placeholder="…or type it"
          className="min-w-0 flex-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-[15px] text-[var(--text)] outline-none placeholder:text-[var(--dim)] focus:border-[var(--accent)]"
        />
        <button
          type="submit"
          className="shrink-0 rounded-full bg-[var(--accent)] px-5 py-2.5 text-sm font-bold text-[var(--accent-ink)]"
        >
          Send
        </button>
      </form>
    </div>
  );
}

/* ------------------------------- video view -------------------------------- */

function VideoView({
  profile,
  voice,
  threadId,
  onClose,
}: {
  profile: Profile;
  voice: VoiceSettings;
  threadId: number | null;
  onClose: () => void;
}) {
  const face = useFaceChat(threadId, voice);
  const [typed, setTyped] = useState("");
  const [showKeyboard, setShowKeyboard] = useState(false);
  const status = face.listening
    ? "Listening…"
    : face.thinking
      ? "Thinking…"
      : face.speaking
        ? "Talking…"
        : "On video with you";

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[#0b1526]" role="dialog" aria-label={`Video chat with ${profile.name}`}>
      <div className="relative flex-1 overflow-hidden">
        <div className="absolute inset-0 flex justify-center bg-[#0b1526]">
          <div className="relative h-full w-full max-w-[480px]">
            <FaceAvatar speaking={face.speaking} className="h-full w-full" imgClassName="object-[50%_32%]" />
          </div>
        </div>
        <div className="absolute inset-x-0 top-0 flex items-center justify-between bg-gradient-to-b from-black/60 to-transparent px-4 pt-safe pb-8">
          <div className="pt-2">
            <p className="font-display text-xl font-bold text-white">{profile.name}</p>
            <p className="text-xs text-white/80" role="status">{status}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="End video chat"
            className="mt-2 flex h-11 w-11 items-center justify-center rounded-full bg-white/15 text-xl text-white backdrop-blur"
          >
            ✕
          </button>
        </div>
        {(face.lastReply || face.lastUser) && (
          <div className="absolute inset-x-4 bottom-4 rounded-3xl bg-black/55 px-5 py-3.5 backdrop-blur">
            {face.lastUser && (
              <p className="text-xs text-white/70">
                <span className="font-semibold text-white">You: </span>
                {face.lastUser}
              </p>
            )}
            {face.lastReply && (
              <p className="mt-0.5 text-[15px] leading-relaxed text-white">
                <span className="font-semibold">{profile.name}: </span>
                {face.lastReply}
              </p>
            )}
          </div>
        )}
      </div>

      <div className="bg-[#0b1526] px-4 pt-3 pb-safe">
        {face.error && <p className="pb-2 text-center text-sm text-[var(--coral)]">{face.error}</p>}
        {showKeyboard && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              face.say(typed);
              setTyped("");
            }}
            className="flex gap-2 pb-3"
          >
            <label htmlFor="video-type" className="sr-only">Type a message</label>
            <input
              id="video-type"
              {...FIELDS.chat.message}
              type="text"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder={`Message ${profile.name}…`}
              className="min-w-0 flex-1 rounded-full border border-white/20 bg-white/10 px-4 py-2.5 text-[15px] text-white outline-none placeholder:text-white/50 focus:border-[var(--accent)]"
            />
            <button
              type="submit"
              className="shrink-0 rounded-full bg-[var(--accent)] px-5 py-2.5 text-sm font-bold text-[var(--accent-ink)]"
            >
              Send
            </button>
          </form>
        )}
        <div className="flex items-center justify-center gap-4 pb-3">
          <button
            type="button"
            onClick={() => setShowKeyboard((s) => !s)}
            aria-label="Type instead of talking"
            aria-pressed={showKeyboard}
            className="flex h-13 w-13 items-center justify-center rounded-full bg-white/12 p-3.5 text-xl text-white backdrop-blur"
          >
            ⌨️
          </button>
          <button
            type="button"
            onClick={face.listen}
            aria-label={face.listening ? "Stop listening" : `Talk to ${profile.name}`}
            aria-pressed={face.listening}
            className={`flex h-16 w-16 items-center justify-center rounded-full text-2xl shadow-xl ${
              face.listening ? "animate-pulse bg-[var(--coral)]" : "bg-[var(--accent)]"
            }`}
          >
            🎙️
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="End video chat and go back to text"
            className="flex h-13 w-13 items-center justify-center rounded-full bg-[var(--coral)] p-3.5 text-xl text-white"
          >
            📞
          </button>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------ threads drawer ----------------------------- */

function ThreadsDrawer({
  activeThreadId,
  onSelect,
  onClose,
  embedded = false,
}: {
  activeThreadId: number | null;
  onSelect: (id: number) => void;
  onClose: () => void;
  embedded?: boolean;
}) {
  const queryClient = useQueryClient();
  const [query, setQuery] = useState("");
  const [editingId, setEditingId] = useState<number | null>(null);
  const [titleDraft, setTitleDraft] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [err, setErr] = useState("");

  const threads = useQuery({
    queryKey: ["threads", query],
    queryFn: () => api.listThreads({ query }),
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["threads"] });
    void queryClient.invalidateQueries({ queryKey: ["bot"] });
  };

  const create = useMutation({
    mutationFn: () => api.createThread({}),
    onSuccess: (d) => {
      invalidate();
      onSelect(d.id);
      onClose();
    },
    onError: (e) => setErr(e instanceof Error ? e.message : "Couldn't start a new chat."),
  });

  const rename = useMutation({
    mutationFn: (v: { id: number; title: string }) => api.renameThread(v),
    onSuccess: () => {
      setEditingId(null);
      invalidate();
    },
    onError: (e) => setErr(e instanceof Error ? e.message : "Couldn't rename that chat."),
  });

  const del = useMutation({
    mutationFn: (id: number) => api.deleteThread({ id }),
    onSuccess: (_d, id) => {
      setConfirmDeleteId(null);
      invalidate();
      if (id === activeThreadId) {
        const other = (threads.data?.threads ?? []).find((t) => t.id !== id);
        if (other) onSelect(other.id);
      }
    },
    onError: (e) => setErr(e instanceof Error ? e.message : "Couldn't delete that chat."),
  });

  return (
    <div
      className={embedded ? "flex min-h-0 flex-1 flex-col" : "fixed inset-0 z-40 flex"}
      role={embedded ? undefined : "dialog"}
      aria-label="Your chats"
    >
      {embedded ? null : (
        <button type="button" aria-label="Close chat list" className="flex-1 bg-black/50" onClick={onClose} />
      )}
      <div className={embedded ? "flex min-h-0 flex-1 flex-col" : "flex w-[85%] max-w-sm flex-col bg-[var(--surface)] shadow-2xl"}>
        <div className="flex items-center justify-between px-4 pt-safe pb-2">
          <h2 className="font-display text-lg font-semibold text-[var(--text)]">💬 Chats</h2>
          <button
            type="button"
            onClick={() => create.mutate()}
            className="rounded-full bg-[var(--accent)] px-3 py-1.5 text-sm font-semibold text-[var(--accent-ink)]"
          >
            ✨ New
          </button>
        </div>
        <div className="px-4 pb-2">
          <label htmlFor="thread-search" className="sr-only">Search chats</label>
          <input
            id="thread-search"
            {...FIELDS.listThreads.query}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search chats…"
            className="w-full rounded-full border border-[var(--border)] bg-[var(--surface2)] px-4 py-2 text-sm text-[var(--text)] outline-none placeholder:text-[var(--dim)] focus:border-[var(--accent)]"
          />
        </div>
        {err && <p className="px-4 pb-2 text-xs text-[var(--coral)]">{err}</p>}
        <div className="flex-1 overflow-y-auto px-2 pb-4">
          {threads.isPending ? (
            <p className="px-2 py-6 text-sm text-[var(--dim)]">🤖✨ Loading chats…</p>
          ) : (threads.data?.threads ?? []).length === 0 ? (
            <p className="px-2 py-6 text-sm text-[var(--dim)]">💬 No chats yet. Start one with ✨ New.</p>
          ) : (
            <ul className="flex flex-col gap-1">
              {(threads.data?.threads ?? []).map((t: Thread) => (
                <li
                  key={t.id}
                  className={`rounded-2xl px-3 py-2.5 ${t.id === activeThreadId ? "bg-[var(--surface2)] ring-1 ring-[var(--accent)]" : ""}`}
                >
                  {editingId === t.id ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!titleDraft.trim()) {
                          setErr("Give the chat a name first.");
                          return;
                        }
                        rename.mutate({ id: t.id, title: titleDraft.trim() });
                      }}
                      className="flex gap-2"
                    >
                      <label htmlFor={`rename-${t.id}`} className="sr-only">Rename chat</label>
                      <input
                        id={`rename-${t.id}`}
                        {...FIELDS.renameThread.title}
                        type="text"
                        value={titleDraft}
                        onChange={(e) => setTitleDraft(e.target.value)}
                        className="min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm text-[var(--text)] outline-none focus:border-[var(--accent)]"
                      />
                      <button type="submit" className="rounded-full bg-[var(--accent)] px-3 py-1 text-sm font-bold text-[var(--accent-ink)]">
                        Save
                      </button>
                    </form>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          onSelect(t.id);
                          onClose();
                        }}
                        className="block w-full text-left"
                      >
                        <span className="block truncate text-[15px] font-semibold text-[var(--text)]">{t.title}</span>
                        <span className="block truncate text-xs text-[var(--dim)]">
                          {t.messageCount} message{t.messageCount === 1 ? "" : "s"}
                          {t.preview ? ` · ${t.preview}` : ""}
                        </span>
                      </button>
                      <span className="mt-1 flex gap-3">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingId(t.id);
                            setTitleDraft(t.title);
                          }}
                          className="text-xs font-semibold text-[var(--accent)]"
                        >
                          Rename
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (confirmDeleteId === t.id) del.mutate(t.id);
                            else setConfirmDeleteId(t.id);
                          }}
                          className="text-xs font-semibold text-[var(--coral)]"
                        >
                          {confirmDeleteId === t.id ? "Tap again to delete" : "Delete"}
                        </button>
                      </span>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

/* ---------------------------------- chat ---------------------------------- */

const REACTIONS = ["👍", "❤️", "😂", "🤖", "✨"] as const;

function BotBubble({
  message,
  name,
  speaking,
  onToggleSpeak,
  refsOpen,
  onToggleRefs,
}: {
  message: Message;
  name: string;
  speaking: boolean;
  onToggleSpeak: () => void;
  refsOpen: boolean;
  onToggleRefs: () => void;
}) {
  const storageKey = `pab-reaction-${message.id}`;
  const [reaction, setReaction] = useState<string | null>(null);
  useEffect(() => {
    try {
      setReaction(localStorage.getItem(storageKey));
    } catch {
      setReaction(null);
    }
  }, [storageKey]);

  function pick(emoji: string) {
    const next = reaction === emoji ? null : emoji;
    setReaction(next);
    try {
      if (next) localStorage.setItem(storageKey, next);
      else localStorage.removeItem(storageKey);
    } catch {
      /* reactions stay on this screen */
    }
  }

  return (
    <li className="flex items-start gap-2">
      <span className="mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--surface2)] text-base" aria-hidden="true">
        🤖
      </span>
      <div className="flex max-w-[85%] flex-col">
        {message.activity.length > 0 && (
          <ul className="mb-1 flex flex-col gap-1" aria-label="Tools used">
            {message.activity.map((item, index) => (
              <li key={`${item.tool}-${index}`} className="text-[11px] leading-snug text-[var(--dim)]">
                <span className="font-semibold text-[var(--text)]">
                  {item.tool === "web_search" ? "🔎" : item.tool === "fetch_page" ? "📄" : item.tool.startsWith("phone_") ? "📱" : item.tool.startsWith("browser_") ? "🌐" : item.tool.includes("schedule") ? "⏰" : "✨"}{" "}
                  {item.label}
                </span>
                {item.detail ? ` · ${item.detail}` : ""}
                {item.image ? (
                  <img src={item.image} alt="Browser screenshot" className="mt-1 max-h-52 max-w-full rounded-xl border border-[var(--border)]" />
                ) : null}
              </li>
            ))}
          </ul>
        )}
        <div className="rounded-3xl rounded-bl-lg bg-[var(--surface)] px-4 py-2.5 text-[15px] leading-relaxed whitespace-pre-wrap text-[var(--text)]">
          {message.content}
        </div>
        <div className="mt-1.5 flex flex-wrap gap-1 pl-1" aria-label="React to this reply">
          {REACTIONS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              aria-pressed={reaction === emoji}
              aria-label={`React with ${emoji}`}
              onClick={() => pick(emoji)}
              className={`rounded-full px-2 py-0.5 text-sm ${
                reaction === emoji ? "bg-[var(--accent)] text-[var(--accent-ink)]" : "bg-[var(--surface2)] text-[var(--text)]"
              }`}
            >
              {emoji}
            </button>
          ))}
        </div>
        <span className="mt-1 flex flex-wrap items-center gap-2 pl-1">
          <span className="text-[11px] text-[var(--dim)]">{timeLabel(message.created_at)}</span>
          <button
            type="button"
            onClick={onToggleSpeak}
            aria-label={speaking ? "Stop listening to this reply" : `Listen to this reply from ${name}`}
            className="rounded-full px-1.5 py-0.5 text-[11px] font-semibold text-[var(--dim)]"
          >
            {speaking ? "⏹️ Stop" : "🔊 Listen"}
          </button>
          {message.refs.length > 0 && (
            <button
              type="button"
              onClick={onToggleRefs}
              aria-expanded={refsOpen}
              className="rounded-full px-1.5 py-0.5 text-[11px] font-semibold text-[var(--dim)]"
            >
              📚 Used {message.refs.length} {refsOpen ? "▲" : "▼"}
            </button>
          )}
        </span>
        {message.refs.length > 0 && refsOpen && (
          <ul className="mt-1.5 flex flex-col gap-1">
            {message.refs.map((r) => (
              <li
                key={`${r.kind}-${r.id}`}
                className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface2)] px-3 py-1.5 text-xs leading-snug text-[var(--dim)]"
              >
                <span className="font-semibold text-[var(--text)]">
                  {r.kind === "note" ? "📚 Teaching" : r.kind === "example" ? "💬 Example" : "🧠 Memory"}:
                </span>{" "}
                {r.label.length > 140 ? `${r.label.slice(0, 140)}…` : r.label}
              </li>
            ))}
          </ul>
        )}
      </div>
    </li>
  );
}

function ChatView({
  profile,
  trainedCount,
  voice,
  threadId,
  onSelectThread,
}: {
  profile: Profile;
  trainedCount: number;
  voice: VoiceSettings;
  threadId: number | null;
  onSelectThread: (id: number) => void;
}) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState("");
  const [draftError, setDraftError] = useState("");
  const [pending, setPending] = useState<{ key: number; text: string }[]>([]);
  const [failed, setFailed] = useState<string | null>(null);
  const [followUps, setFollowUps] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [openRefsId, setOpenRefsId] = useState<number | null>(null);
  const [speakingId, setSpeakingId] = useState<number | null>(null);
  const [listening, setListening] = useState(false);
  const keyRef = useRef(0);
  const bottomRef = useRef<HTMLDivElement>(null);
  const recognitionRef = useRef<RecognitionLike | null>(null);
  const attachRef = useRef<HTMLInputElement>(null);

  const threads = useQuery({
    queryKey: ["threads", ""],
    queryFn: () => api.listThreads({ query: "" }),
  });

  useEffect(() => {
    if (threadId == null && threads.data && threads.data.threads.length > 0) {
      const first = threads.data.threads[0];
      if (first) onSelectThread(first.id);
    }
  }, [threadId, threads.data, onSelectThread]);

  const activeThread = (threads.data?.threads ?? []).find((t) => t.id === threadId);

  const messages = useQuery({
    queryKey: ["messages", threadId],
    queryFn: () => api.listMessages({ threadId: threadId ?? 0 }),
    enabled: threadId != null,
  });

  const send = useMutation({
    mutationFn: (text: string) => api.chat({ threadId: threadId ?? 0, message: text }),
    onSuccess: (data, text) => {
      setPending((p) => p.filter((item) => item.text !== text));
      setFollowUps(data.followUps);
      const bits: string[] = [];
      if (data.learned.length > 0) bits.push(`🧠 Learned: ${data.learned.join(" · ")}`);
      if (data.filesChanged.length > 0)
        bits.push(`📁 ${data.filesChanged.map((f) => `${f.op} ${f.name}`).join(", ")}`);
      setNotice(bits.length > 0 ? bits.join("  ") : null);
      void queryClient.invalidateQueries({ queryKey: ["messages", threadId] });
      void queryClient.invalidateQueries({ queryKey: ["threads"] });
      void queryClient.invalidateQueries({ queryKey: ["bot"] });
      void queryClient.invalidateQueries({ queryKey: ["files"] });
      void queryClient.invalidateQueries({ queryKey: ["memories"] });
      if (voice.autoRead) {
        setSpeakingId(data.botMessage.id);
        speakText(data.botMessage.content, voice, () => setSpeakingId(null));
      }
    },
    onError: (_err, text) => {
      setPending((p) => p.filter((item) => item.text !== text));
      setFailed(text);
    },
  });

  const list = messages.data?.messages ?? [];
  const busy = pending.length > 0;

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [list.length, pending.length, threadId]);

  function doSend(text: string) {
    const trimmed = text.trim();
    if (!trimmed) {
      setDraftError("Type a message first.");
      return;
    }
    if (threadId == null) {
      setDraftError("Your chats are still loading — one second.");
      return;
    }
    setDraftError("");
    setFailed(null);
    setFollowUps([]);
    setNotice(null);
    keyRef.current += 1;
    setPending((p) => [...p, { key: keyRef.current, text: trimmed }]);
    send.mutate(trimmed);
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    doSend(draft);
    setDraft("");
  }

  function toggleListen() {
    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }
    const Ctor = recognitionCtor();
    if (!Ctor) {
      setDraftError("Voice input isn't available in this browser — typing works great though.");
      return;
    }
    const rec = new Ctor();
    rec.lang = "en-US";
    rec.interimResults = false;
    rec.continuous = false;
    rec.onresult = (e) => {
      const last = e.results[e.results.length - 1];
      const alt = last?.[0];
      if (alt) setDraft((d) => (d ? `${d} ${alt.transcript}` : alt.transcript));
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  }

  function toggleSpeak(m: Message) {
    if (speakingId === m.id) {
      stopSpeaking();
      setSpeakingId(null);
      return;
    }
    setSpeakingId(m.id);
    speakText(m.content, voice, () => setSpeakingId(null));
  }

  async function onAttach(file: File) {
    const room = 2000 - draft.length;
    if (room < 8) {
      setDraftError("That message is full. Send it before attaching more.");
      return;
    }
    const isText = file.type.startsWith("text/") || /\.(txt|md|json|csv)$/i.test(file.name);
    let piece = `📎 ${file.name}`;
    if (isText) {
      const text = (await file.text()).trim();
      if (text) piece = `📎 ${file.name}\n${text}`;
    }
    piece = piece.slice(0, Math.max(0, room - 1));
    setDraft((current) => (current ? `${current}\n${piece}` : piece).slice(0, 2000));
    setDraftError("");
  }

  function exportChat() {
    const lines = list.map(
      (m) => `[${new Date(m.created_at).toLocaleString()}] ${m.role === "user" ? "You" : profile.name}: ${m.content}`,
    );
    downloadTextFile(`${(activeThread?.title ?? "chat").replace(/[^\w-]+/g, "-")}.txt`, lines.join("\n\n"));
  }

  const starters = ["Hey, who are you?", "What have I taught you so far?", "Save a note for me in a file called notes.txt"];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {list.length > 0 ? (
        <div className="flex justify-end px-4 pt-2">
          <button type="button" onClick={exportChat} className="rounded-full px-3 py-1 text-sm font-semibold text-[var(--dim)]">
            📤 Export
          </button>
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-3">
        {threadId == null || messages.isPending ? (
          <p className="py-10 text-center text-sm text-[var(--dim)]">🤖✨ Loading this chat…</p>
        ) : messages.error ? (
          <div className="py-10 text-center">
            <p className="text-sm text-[var(--dim)]">The chat couldn't load.</p>
            <button
              type="button"
              onClick={() => void messages.refetch()}
              className="mt-3 rounded-full bg-[var(--accent)] px-5 py-2 text-sm font-semibold text-[var(--accent-ink)]"
            >
              Try again
            </button>
          </div>
        ) : list.length === 0 && pending.length === 0 ? (
          <div className="py-10 text-center">
            <p className="text-5xl" aria-hidden="true">🤖✨</p>
            <h2 className="font-display mt-4 text-2xl font-semibold text-[var(--text)]">{profile.name}</h2>
            <p className="mx-auto mt-2 max-w-xs text-sm leading-relaxed text-[var(--dim)]">
              {profile.greeting.trim()
                ? profile.greeting
                : trainedCount === 0
                  ? "I'm brand new 🦾💬. Say hey, then open 📚 Training and teach me something."
                  : "Hey 💬 Ask me something you taught me and see what I've learned ✨"}
            </p>
            <div className="mt-6 flex flex-col items-center gap-2">
              {starters.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => doSend(s)}
                  className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm text-[var(--text)]"
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <ol className="flex flex-col gap-3 pb-2">
            {list.map((m: Message) =>
              m.role === "user" ? (
                <li key={m.id} className="flex flex-col items-end">
                  <div className="max-w-[85%] rounded-3xl rounded-br-lg bg-[var(--accent)] px-4 py-2.5 text-[15px] leading-snug whitespace-pre-wrap text-[var(--accent-ink)]">
                    {m.content}
                  </div>
                  <span className="mt-1 pr-1 text-[11px] text-[var(--dim)]">{timeLabel(m.created_at)}</span>
                </li>
              ) : (
                <BotBubble
                  key={m.id}
                  message={m}
                  name={profile.name}
                  speaking={speakingId === m.id}
                  onToggleSpeak={() => toggleSpeak(m)}
                  refsOpen={openRefsId === m.id}
                  onToggleRefs={() => setOpenRefsId(openRefsId === m.id ? null : m.id)}
                />
              ),
            )}
            {pending.map((p) => (
              <li key={p.key} className="flex flex-col items-end opacity-70">
                <div className="max-w-[85%] rounded-3xl rounded-br-lg bg-[var(--accent)] px-4 py-2.5 text-[15px] leading-snug whitespace-pre-wrap text-[var(--accent-ink)]">
                  {p.text}
                </div>
              </li>
            ))}
            {busy && (
              <li className="flex items-start gap-2">
                <span className="mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--surface2)] text-base" aria-hidden="true">🤖</span>
                <div className="rounded-3xl rounded-bl-lg bg-[var(--surface)] px-4 py-3" aria-label={`${profile.name} is typing`}>
                  <span className="text-sm text-[var(--dim)]">🤖✨ Working…</span>
                </div>
              </li>
            )}
          </ol>
        )}
        {failed && (
          <div className="mt-2 flex items-center justify-between gap-3 rounded-2xl border border-[var(--coral)] bg-[var(--surface)] px-4 py-3">
            <p className="text-sm text-[var(--text)]">That message didn't go through.</p>
            <button
              type="button"
              onClick={() => doSend(failed)}
              className="shrink-0 rounded-full bg-[var(--coral)] px-4 py-1.5 text-sm font-semibold text-white"
            >
              Retry
            </button>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      <div className="shrink-0 border-t border-[var(--border)] bg-[var(--bg)] px-3 pt-2.5 pb-safe">
        {notice && (
          <div className="mb-2 flex items-start justify-between gap-2 rounded-2xl bg-[var(--surface2)] px-3.5 py-2">
            <p className="text-xs leading-relaxed text-[var(--text)]">{notice}</p>
            <button
              type="button"
              aria-label="Dismiss"
              onClick={() => setNotice(null)}
              className="shrink-0 px-1 text-sm text-[var(--dim)]"
            >
              ✕
            </button>
          </div>
        )}
        {followUps.length > 0 && !busy && (
          <div className="mb-2 flex flex-wrap gap-1.5" aria-label="Suggested follow-ups">
            {followUps.map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => doSend(f)}
                className="rounded-full border border-[var(--accent)] bg-[var(--surface)] px-3 py-1.5 text-xs font-medium text-[var(--text)]"
              >
                {f}
              </button>
            ))}
          </div>
        )}
        <form onSubmit={onSubmit}>
          <div className="flex items-end gap-2 rounded-[28px] border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5">
            <button
              type="button"
              onClick={() => attachRef.current?.click()}
              aria-label="Attach a file"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-lg"
            >
              📎
            </button>
            <input
              ref={attachRef}
              type="file"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void onAttach(file);
              }}
            />
            <label htmlFor="chat-message" className="sr-only">
              Message {profile.name}
            </label>
            <textarea
              id="chat-message"
              {...FIELDS.chat.message}
              rows={1}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  onSubmit(e);
                }
              }}
              placeholder={listening ? "🎙️ Listening…" : `Message ${profile.name}`}
              className="max-h-32 min-h-11 flex-1 resize-none bg-transparent px-1 py-2.5 text-[15px] text-[var(--text)] outline-none placeholder:text-[var(--dim)]"
            />
            <button
              type="button"
              onClick={toggleListen}
              aria-label={listening ? "Stop voice input" : "Use voice input"}
              aria-pressed={listening}
              className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-lg ${
                listening ? "animate-pulse bg-[var(--coral)] text-white" : ""
              }`}
            >
              🎙️
            </button>
            <button
              type="submit"
              aria-label={`Send message to ${profile.name}`}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-lg font-bold text-[var(--accent-ink)]"
            >
              ↑
            </button>
          </div>
          {draftError && <p className="pt-1.5 pl-2 text-xs text-[var(--coral)]">{draftError}</p>}
        </form>
      </div>
    </div>
  );
}

/* ---------------------------------- train --------------------------------- */

function TrainView({ profile }: { profile: Profile }) {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const training = useQuery({
    queryKey: ["training", search],
    queryFn: () => api.listTraining({ query: search }),
  });
  const [note, setNote] = useState("");
  const [noteError, setNoteError] = useState("");
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [exampleError, setExampleError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [editNoteId, setEditNoteId] = useState<number | null>(null);
  const [editNoteText, setEditNoteText] = useState("");
  const [editExId, setEditExId] = useState<number | null>(null);
  const [editExQ, setEditExQ] = useState("");
  const [editExA, setEditExA] = useState("");
  const [pasteText, setPasteText] = useState("");
  const [importMsg, setImportMsg] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["training"] });
    void queryClient.invalidateQueries({ queryKey: ["bot"] });
  };
  const onErr = (e: unknown) => setSaveError(e instanceof Error ? e.message : "Something didn't save.");

  const addNote = useMutation({
    mutationFn: (content: string) => api.addNote({ content }),
    onSuccess: () => {
      setNote("");
      setSaveError("");
      invalidate();
    },
    onError: onErr,
  });
  const updateNote = useMutation({
    mutationFn: (v: { id: number; content: string }) => api.updateNote(v),
    onSuccess: () => {
      setEditNoteId(null);
      invalidate();
    },
    onError: onErr,
  });
  const deleteNote = useMutation({ mutationFn: (id: number) => api.deleteNote({ id }), onSuccess: invalidate, onError: onErr });
  const addExample = useMutation({
    mutationFn: (v: { question: string; answer: string }) => api.addExample(v),
    onSuccess: () => {
      setQuestion("");
      setAnswer("");
      setSaveError("");
      invalidate();
    },
    onError: onErr,
  });
  const updateExample = useMutation({
    mutationFn: (v: { id: number; question: string; answer: string }) => api.updateExample(v),
    onSuccess: () => {
      setEditExId(null);
      invalidate();
    },
    onError: onErr,
  });
  const deleteExample = useMutation({ mutationFn: (id: number) => api.deleteExample({ id }), onSuccess: invalidate, onError: onErr });
  const importNotes = useMutation({
    mutationFn: (texts: string[]) => api.importNotes({ texts }),
    onSuccess: (d) => {
      setImportMsg(`Imported ${d.added} new teaching${d.added === 1 ? "" : "s"}.`);
      setPasteText("");
      invalidate();
    },
    onError: onErr,
  });

  function submitNote(e: FormEvent) {
    e.preventDefault();
    if (!note.trim()) {
      setNoteError("Write something to teach your bot first.");
      return;
    }
    setNoteError("");
    addNote.mutate(note.trim());
  }

  function submitExample(e: FormEvent) {
    e.preventDefault();
    if (!question.trim() || !answer.trim()) {
      setExampleError("Fill in both the question and the answer.");
      return;
    }
    setExampleError("");
    addExample.mutate({ question: question.trim(), answer: answer.trim() });
  }

  async function onFileChosen(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const text = await file.text();
    const chunks = chunkText(text);
    if (chunks.length === 0) {
      setSaveError("That file didn't have any readable text in it.");
      return;
    }
    importNotes.mutate(chunks);
  }

  function submitPasteImport(e: FormEvent) {
    e.preventDefault();
    const chunks = chunkText(pasteText);
    if (chunks.length === 0) {
      setSaveError("Paste some text first, then import it.");
      return;
    }
    importNotes.mutate(chunks);
  }

  const data = training.data;
  const cardCls = "rounded-2xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-4 py-3";
  const smallBtn = "rounded-full px-2 py-1 text-sm font-semibold";

  return (
    <div className="px-4 pt-4 pb-4">
      <h2 className="font-display text-2xl font-bold text-[var(--text)]">Train {profile.name}</h2>
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
        This is {profile.name}'s knowledge base. When you chat, it picks the teachings most relevant
        to your message — and shows you which ones it used under each reply.
      </p>
      <LearnedTaskList />

      <div className="mt-4">
        <label htmlFor="kb-search" className="sr-only">Search the knowledge base</label>
        <input
          id="kb-search"
          {...FIELDS.listTraining.query}
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search everything you've taught…"
          className="w-full rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-[15px] text-[var(--text)] outline-none placeholder:text-[var(--dim)] focus:border-[var(--accent)]"
        />
      </div>

      {saveError && (
        <p className="mt-3 rounded-2xl border border-[var(--coral)] bg-[var(--surface)] px-4 py-2.5 text-sm text-[var(--text)]">
          {saveError}
        </p>
      )}

      <section aria-label="Teach a fact or rule" className="mt-5">
        <h3 className="font-display text-lg font-bold text-[var(--text)]">Teach it something</h3>
        <p className="mt-0.5 text-sm text-[var(--dim)]">
          A fact about you, your stuff, your plans — or a rule like "always answer short."
        </p>
        <form onSubmit={submitNote} className="mt-3">
          <label htmlFor="teach-note" className="sr-only">Fact or rule to teach {profile.name}</label>
          <textarea
            id="teach-note"
            {...FIELDS.addNote.content}
            rows={3}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="e.g. My land is at 6420 Amos Trail and I'm fixing it up."
            className="w-full resize-none rounded-2xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-[15px] text-[var(--text)] outline-none placeholder:text-[var(--dim)] focus:border-[var(--accent)]"
          />
          {noteError && <p className="pt-1 text-xs text-[var(--coral)]">{noteError}</p>}
          <button
            type="submit"
            disabled={addNote.isPending}
            className="mt-2 w-full rounded-full bg-[var(--accent)] py-2.5 text-[15px] font-bold text-[var(--accent-ink)] disabled:opacity-60"
          >
            {addNote.isPending ? "Teaching…" : `Teach ${profile.name}`}
          </button>
        </form>

        {data && data.notes.length > 0 && (
          <ul className="mt-4 flex flex-col gap-2">
            {data.notes.map((n) => (
              <li key={n.id} className={cardCls}>
                {editNoteId === n.id ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!editNoteText.trim()) {
                        setSaveError("The teaching can't be empty — write it or hit Cancel.");
                        return;
                      }
                      updateNote.mutate({ id: n.id, content: editNoteText.trim() });
                    }}
                  >
                    <label htmlFor={`edit-note-${n.id}`} className="sr-only">Edit teaching</label>
                    <textarea
                      id={`edit-note-${n.id}`}
                      {...FIELDS.updateNote.content}
                      rows={3}
                      value={editNoteText}
                      onChange={(e) => setEditNoteText(e.target.value)}
                      className="w-full resize-none rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 py-2 text-[15px] text-[var(--text)] outline-none focus:border-[var(--accent)]"
                    />
                    <span className="mt-2 flex gap-2">
                      <button type="submit" className={`${smallBtn} bg-[var(--accent)] text-[var(--accent-ink)]`}>Save</button>
                      <button type="button" onClick={() => setEditNoteId(null)} className={`${smallBtn} text-[var(--dim)]`}>Cancel</button>
                    </span>
                  </form>
                ) : (
                  <div className="flex items-start gap-3">
                    <p className="flex-1 text-[15px] leading-snug whitespace-pre-wrap text-[var(--text)]">{n.content}</p>
                    <span className="flex shrink-0 flex-col items-end">
                      <button
                        type="button"
                        onClick={() => {
                          setEditNoteId(n.id);
                          setEditNoteText(n.content);
                        }}
                        className={`${smallBtn} text-[var(--accent)]`}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        aria-label={`Forget teaching: ${n.content.slice(0, 40)}`}
                        onClick={() => deleteNote.mutate(n.id)}
                        className={`${smallBtn} text-[var(--coral)]`}
                      >
                        Forget
                      </button>
                    </span>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Teach by example" className="mt-8">
        <h3 className="font-display text-lg font-bold text-[var(--text)]">Teach by example</h3>
        <p className="mt-0.5 text-sm text-[var(--dim)]">Show {profile.name} a question and exactly how it should answer it.</p>
        <form onSubmit={submitExample} className="mt-3 flex flex-col gap-2">
          <label htmlFor="example-question" className="sr-only">Example question</label>
          <input
            id="example-question"
            {...FIELDS.addExample.question}
            type="text"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="When I ask… e.g. What's the plan today?"
            className="w-full rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-[15px] text-[var(--text)] outline-none placeholder:text-[var(--dim)] focus:border-[var(--accent)]"
          />
          <label htmlFor="example-answer" className="sr-only">How {profile.name} should answer</label>
          <textarea
            id="example-answer"
            {...FIELDS.addExample.answer}
            rows={2}
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
            placeholder={`${profile.name} should say…`}
            className="w-full resize-none rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-[15px] text-[var(--text)] outline-none placeholder:text-[var(--dim)] focus:border-[var(--accent)]"
          />
          {exampleError && <p className="text-xs text-[var(--coral)]">{exampleError}</p>}
          <button
            type="submit"
            disabled={addExample.isPending}
            className="rounded-full bg-[var(--accent)] py-2.5 text-[15px] font-bold text-[var(--accent-ink)] disabled:opacity-60"
          >
            {addExample.isPending ? "Saving…" : "Save example"}
          </button>
        </form>

        {data && data.examples.length > 0 && (
          <ul className="mt-4 flex flex-col gap-2">
            {data.examples.map((ex) => (
              <li key={ex.id} className={cardCls}>
                {editExId === ex.id ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!editExQ.trim() || !editExA.trim()) {
                        setSaveError("Both the question and the answer need text.");
                        return;
                      }
                      updateExample.mutate({ id: ex.id, question: editExQ.trim(), answer: editExA.trim() });
                    }}
                    className="flex flex-col gap-2"
                  >
                    <label htmlFor={`edit-exq-${ex.id}`} className="sr-only">Edit example question</label>
                    <input
                      id={`edit-exq-${ex.id}`}
                      {...FIELDS.updateExample.question}
                      type="text"
                      value={editExQ}
                      onChange={(e) => setEditExQ(e.target.value)}
                      className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 py-2 text-[15px] text-[var(--text)] outline-none focus:border-[var(--accent)]"
                    />
                    <label htmlFor={`edit-exa-${ex.id}`} className="sr-only">Edit example answer</label>
                    <textarea
                      id={`edit-exa-${ex.id}`}
                      {...FIELDS.updateExample.answer}
                      rows={2}
                      value={editExA}
                      onChange={(e) => setEditExA(e.target.value)}
                      className="w-full resize-none rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 py-2 text-[15px] text-[var(--text)] outline-none focus:border-[var(--accent)]"
                    />
                    <span className="flex gap-2">
                      <button type="submit" className={`${smallBtn} bg-[var(--accent)] text-[var(--accent-ink)]`}>Save</button>
                      <button type="button" onClick={() => setEditExId(null)} className={`${smallBtn} text-[var(--dim)]`}>Cancel</button>
                    </span>
                  </form>
                ) : (
                  <div className="flex items-start gap-3">
                    <div className="flex-1">
                      <p className="text-[15px] leading-snug text-[var(--text)]">
                        <span className="font-semibold text-[var(--dim)]">You ask: </span>
                        {ex.question}
                      </p>
                      <p className="mt-1 text-[15px] leading-snug text-[var(--text)]">
                        <span className="font-semibold text-[var(--dim)]">{profile.name} says: </span>
                        {ex.answer}
                      </p>
                    </div>
                    <span className="flex shrink-0 flex-col items-end">
                      <button
                        type="button"
                        onClick={() => {
                          setEditExId(ex.id);
                          setEditExQ(ex.question);
                          setEditExA(ex.answer);
                        }}
                        className={`${smallBtn} text-[var(--accent)]`}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        aria-label={`Forget example: ${ex.question.slice(0, 40)}`}
                        onClick={() => deleteExample.mutate(ex.id)}
                        className={`${smallBtn} text-[var(--coral)]`}
                      >
                        Forget
                      </button>
                    </span>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Import training text" className="mt-8">
        <h3 className="font-display text-lg font-bold text-[var(--text)]">Import training</h3>
        <p className="mt-0.5 text-sm text-[var(--dim)]">
          Upload a text file or paste a block of text. Blank lines split it into separate teachings.
        </p>
        <input
          ref={fileRef}
          type="file"
          accept=".txt,.md,.csv,.json,text/plain"
          onChange={onFileChosen}
          className="hidden"
          aria-label="Upload a text file for training"
        />
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          disabled={importNotes.isPending}
          className="mt-3 w-full rounded-full border border-[var(--border)] bg-[var(--surface)] py-2.5 text-[15px] font-semibold text-[var(--text)] disabled:opacity-60"
        >
          📄 Upload a text file
        </button>
        <form onSubmit={submitPasteImport} className="mt-3">
          <label htmlFor="paste-import" className="sr-only">Paste text to import as teachings</label>
          <textarea
            id="paste-import"
            rows={4}
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            placeholder="Paste a bunch of facts here, one per paragraph…"
            className="w-full resize-none rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-[15px] text-[var(--text)] outline-none placeholder:text-[var(--dim)] focus:border-[var(--accent)]"
          />
          <button
            type="submit"
            disabled={importNotes.isPending}
            className="mt-2 w-full rounded-full bg-[var(--accent)] py-2.5 text-[15px] font-bold text-[var(--accent-ink)] disabled:opacity-60"
          >
            {importNotes.isPending ? "Importing…" : "Import pasted text"}
          </button>
        </form>
        {importMsg && <p className="mt-2 text-sm font-semibold text-[var(--accent)]">{importMsg}</p>}
      </section>

      {training.isPending ? (
        <p className="py-6 text-center text-sm text-[var(--dim)]">Loading training…</p>
      ) : data && data.notes.length === 0 && data.examples.length === 0 ? (
        <p className="mt-8 rounded-2xl bg-[var(--surface2)] px-4 py-4 text-center text-sm text-[var(--dim)]">
          {search
            ? "Nothing you've taught matches that search."
            : `Nothing taught yet. ${profile.name} is a blank slate — its first lesson is up to you.`}
        </p>
      ) : null}
    </div>
  );
}

/* --------------------------------- memory --------------------------------- */

function MemoryView({ profile, onToggleLearn }: { profile: Profile; onToggleLearn: (enabled: boolean) => void }) {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const memories = useQuery({
    queryKey: ["memories", search],
    queryFn: () => api.listMemories({ query: search }),
  });
  const [draft, setDraft] = useState("");
  const [err, setErr] = useState("");
  const [editId, setEditId] = useState<number | null>(null);
  const [editText, setEditText] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["memories"] });
    void queryClient.invalidateQueries({ queryKey: ["bot"] });
  };
  const onErr = (e: unknown) => setErr(e instanceof Error ? e.message : "Something didn't save.");

  const add = useMutation({
    mutationFn: (content: string) => api.addMemory({ content }),
    onSuccess: () => {
      setDraft("");
      setErr("");
      invalidate();
    },
    onError: onErr,
  });
  const update = useMutation({
    mutationFn: (v: { id: number; content: string }) => api.updateMemory(v),
    onSuccess: () => {
      setEditId(null);
      invalidate();
    },
    onError: onErr,
  });
  const del = useMutation({ mutationFn: (id: number) => api.deleteMemory({ id }), onSuccess: invalidate, onError: onErr });
  const clear = useMutation({
    mutationFn: () => api.clearMemories({}),
    onSuccess: () => {
      setConfirmClear(false);
      invalidate();
    },
    onError: onErr,
  });
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => api.setLearnEnabled({ enabled }),
    onSuccess: (_d, enabled) => {
      onToggleLearn(enabled);
      void queryClient.invalidateQueries({ queryKey: ["bot"] });
    },
    onError: onErr,
  });

  const list = memories.data?.memories ?? [];
  const smallBtn = "rounded-full px-2 py-1 text-sm font-semibold";

  return (
    <div className="px-4 pt-4 pb-4">
      <h2 className="font-display text-2xl font-bold text-[var(--text)]">{profile.name}'s memory</h2>
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
        Long-term memory. As you chat, {profile.name} picks out facts about you and remembers them
        here — across every chat, for good, until you delete them.
      </p>

      <div className="mt-4 flex items-center justify-between gap-3 rounded-2xl bg-[var(--surface)] px-4 py-3 ring-1 ring-[var(--border)]">
        <div>
          <p className="text-[15px] font-semibold text-[var(--text)]">Learn from my chats</p>
          <p className="text-xs text-[var(--dim)]">
            {profile.learnEnabled ? "On — new facts get remembered automatically" : "Off — memory only grows when you add to it"}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={profile.learnEnabled}
          aria-label="Learn from my chats"
          onClick={() => toggle.mutate(!profile.learnEnabled)}
          className={`relative h-8 w-14 shrink-0 rounded-full transition-colors ${profile.learnEnabled ? "bg-[var(--accent)]" : "bg-[var(--border)]"}`}
        >
          <span
            className={`absolute top-1 h-6 w-6 rounded-full bg-white shadow transition-all ${profile.learnEnabled ? "left-7" : "left-1"}`}
          />
        </button>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!draft.trim()) {
            setErr("Write the memory first.");
            return;
          }
          setErr("");
          add.mutate(draft.trim());
        }}
        className="mt-4"
      >
        <label htmlFor="memory-add" className="sr-only">Add a memory by hand</label>
        <textarea
          id="memory-add"
          {...FIELDS.addMemory.content}
          rows={2}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Add a memory by hand… e.g. My dog's name is Biscuit."
          className="w-full resize-none rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-[15px] text-[var(--text)] outline-none placeholder:text-[var(--dim)] focus:border-[var(--accent)]"
        />
        <button
          type="submit"
          disabled={add.isPending}
          className="mt-2 w-full rounded-full bg-[var(--accent)] py-2.5 text-[15px] font-bold text-[var(--accent-ink)] disabled:opacity-60"
        >
          {add.isPending ? "Saving…" : "Save memory"}
        </button>
      </form>

      <div className="mt-4">
        <label htmlFor="memory-search" className="sr-only">Search memories</label>
        <input
          id="memory-search"
          {...FIELDS.listMemories.query}
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search memories…"
          className="w-full rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-[15px] text-[var(--text)] outline-none placeholder:text-[var(--dim)] focus:border-[var(--accent)]"
        />
      </div>

      {err && <p className="mt-3 text-sm text-[var(--coral)]">{err}</p>}

      {memories.isPending ? (
        <p className="py-8 text-center text-sm text-[var(--dim)]">Loading memories…</p>
      ) : list.length === 0 ? (
        <p className="mt-6 rounded-2xl bg-[var(--surface2)] px-4 py-4 text-center text-sm text-[var(--dim)]">
          {search
            ? "No memories match that search."
            : `No memories yet. Chat with ${profile.name} about your life and watch this fill up — or add the first one by hand above.`}
        </p>
      ) : (
        <ul className="mt-4 flex flex-col gap-2">
          {list.map((m) => (
            <li key={m.id} className="rounded-2xl bg-[var(--surface)] px-4 py-3 ring-1 ring-[var(--border)]">
              {editId === m.id ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!editText.trim()) {
                      setErr("The memory can't be empty — write it or hit Cancel.");
                      return;
                    }
                    update.mutate({ id: m.id, content: editText.trim() });
                  }}
                >
                  <label htmlFor={`edit-memory-${m.id}`} className="sr-only">Edit memory</label>
                  <textarea
                    id={`edit-memory-${m.id}`}
                    {...FIELDS.updateMemory.content}
                    rows={2}
                    value={editText}
                    onChange={(e) => setEditText(e.target.value)}
                    className="w-full resize-none rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-3 py-2 text-[15px] text-[var(--text)] outline-none focus:border-[var(--accent)]"
                  />
                  <span className="mt-2 flex gap-2">
                    <button type="submit" className={`${smallBtn} bg-[var(--accent)] text-[var(--accent-ink)]`}>Save</button>
                    <button type="button" onClick={() => setEditId(null)} className={`${smallBtn} text-[var(--dim)]`}>Cancel</button>
                  </span>
                </form>
              ) : (
                <div className="flex items-start gap-3">
                  <div className="flex-1">
                    <p className="text-[15px] leading-snug whitespace-pre-wrap text-[var(--text)]">{m.content}</p>
                    <p className="mt-1 text-[11px] text-[var(--dim)]">
                      {m.source === "chat" ? "🧠 Learned from a chat" : "✍️ Added by you"} ·{" "}
                      {new Date(m.created_at).toLocaleDateString([], { month: "short", day: "numeric" })}
                    </p>
                  </div>
                  <span className="flex shrink-0 flex-col items-end">
                    <button
                      type="button"
                      onClick={() => {
                        setEditId(m.id);
                        setEditText(m.content);
                      }}
                      className={`${smallBtn} text-[var(--accent)]`}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete memory: ${m.content.slice(0, 40)}`}
                      onClick={() => del.mutate(m.id)}
                      className={`${smallBtn} text-[var(--coral)]`}
                    >
                      Delete
                    </button>
                  </span>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {list.length > 0 && (
        <button
          type="button"
          onClick={() => {
            if (confirmClear) clear.mutate();
            else setConfirmClear(true);
          }}
          className="mt-6 w-full rounded-full border border-[var(--coral)] px-4 py-2.5 text-[15px] font-semibold text-[var(--coral)]"
        >
          {confirmClear ? "Tap again — forget ALL memories?" : "Forget all memories"}
        </button>
      )}
    </div>
  );
}

/* ------------------------------- computer --------------------------------- */

type ComputerSub = "files" | "code" | "terminal" | "notes" | "work";

function ComputerView({ profile }: { profile: Profile }) {
  const queryClient = useQueryClient();
  const [sub, setSub] = useState<ComputerSub>("files");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [newName, setNewName] = useState("");
  const [err, setErr] = useState("");
  const [editorName, setEditorName] = useState("");
  const [editorContent, setEditorContent] = useState("");
  const [runOutput, setRunOutput] = useState("");
  const [termLines, setTermLines] = useState<{ cmd: string; out: string }[]>([]);
  const [termInput, setTermInput] = useState("");
  const termInit = useRef(false);
  const termBottomRef = useRef<HTMLDivElement>(null);

  const files = useQuery({ queryKey: ["files"], queryFn: () => api.listFiles({}) });
  const fileList: VcFile[] = files.data?.files ?? [];

  const fileData = useQuery({
    queryKey: ["file", selectedId],
    queryFn: () => api.readFile({ id: selectedId ?? 0 }),
    enabled: selectedId != null,
  });

  useEffect(() => {
    if (fileData.data) {
      setEditorName(fileData.data.name);
      setEditorContent(fileData.data.content);
      setRunOutput("");
    }
  }, [fileData.data]);

  const history = useQuery({
    queryKey: ["term-history"],
    queryFn: () => api.terminalHistory({ limit: 60 }),
  });
  useEffect(() => {
    if (history.data && !termInit.current) {
      termInit.current = true;
      setTermLines(history.data.entries.map((e) => ({ cmd: e.command, out: e.output })));
    }
  }, [history.data]);

  useEffect(() => {
    termBottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [termLines.length]);

  const invalidateFiles = () => {
    void queryClient.invalidateQueries({ queryKey: ["files"] });
    void queryClient.invalidateQueries({ queryKey: ["bot"] });
  };
  const onErr = (e: unknown) => setErr(e instanceof Error ? e.message : "Something went wrong with that file.");

  const saveFile = useMutation({
    mutationFn: (v: { id?: number; name: string; content: string }) => api.saveFile(v),
    onSuccess: (d) => {
      setSelectedId(d.id);
      setErr("");
      invalidateFiles();
      void queryClient.invalidateQueries({ queryKey: ["file", d.id] });
    },
    onError: onErr,
  });
  const deleteFile = useMutation({
    mutationFn: (id: number) => api.deleteFile({ id }),
    onSuccess: (_d, id) => {
      if (selectedId === id) setSelectedId(null);
      invalidateFiles();
    },
    onError: onErr,
  });
  const terminal = useMutation({
    mutationFn: (command: string) => api.terminal({ command }),
    onSuccess: (d, command) => {
      if (d.output === "__CLEAR__") setTermLines([]);
      else setTermLines((lines) => [...lines, { cmd: command, out: d.output }]);
      invalidateFiles();
    },
    onError: onErr,
  });
  const clearHistory = useMutation({
    mutationFn: () => api.clearTerminalHistory({}),
    onSuccess: () => setTermLines([]),
    onError: onErr,
  });
  const runCode = useMutation({
    mutationFn: (code: string) => api.runCode({ code }),
    onSuccess: (d) => setRunOutput(d.output),
    onError: (e) => setRunOutput(e instanceof Error ? e.message : "The code couldn't run."),
  });

  function openFile(id: number, to: ComputerSub = "code") {
    setSelectedId(id);
    setSub(to);
  }

  function createFile(nameRaw: string, content = "") {
    const name = nameRaw.trim();
    if (!name) {
      setErr("Give the file a name first.");
      return;
    }
    setErr("");
    saveFile.mutate({ name, content });
    setNewName("");
    setSub("code");
  }

  function submitTerminal(e: FormEvent) {
    e.preventDefault();
    const cmd = termInput.trim();
    if (!cmd) return;
    setTermInput("");
    terminal.mutate(cmd);
  }

  const notes = fileList.filter((f) => /\.(txt|md)$/i.test(f.name));
  const botFiles = fileList.filter((f) => f.source === "bot");
  const isJs = /\.m?js$/i.test(editorName);
  const subs: { key: ComputerSub; label: string }[] = [
    { key: "files", label: "📁 Files" },
    { key: "code", label: "⌨️ Editor" },
    { key: "terminal", label: "🖥️ Terminal" },
    { key: "notes", label: "📝 Notes" },
    { key: "work", label: "🤖 Her work" },
  ];

  const fileRow = (f: VcFile) => (
    <li key={f.id} className="flex items-center gap-3 rounded-2xl bg-[var(--surface)] px-4 py-3 ring-1 ring-[var(--border)]">
      <button type="button" onClick={() => openFile(f.id)} className="min-w-0 flex-1 text-left">
        <span className="block truncate text-[15px] font-semibold text-[var(--text)]">{f.name}</span>
        <span className="block text-xs text-[var(--dim)]">
          {f.size} chars · {f.source === "bot" ? `saved by ${profile.name}` : f.source === "terminal" ? "from the terminal" : "yours"} ·{" "}
          {new Date(f.updated_at).toLocaleDateString([], { month: "short", day: "numeric" })}
        </span>
      </button>
      <button
        type="button"
        aria-label={`Delete file ${f.name}`}
        onClick={() => deleteFile.mutate(f.id)}
        className="shrink-0 rounded-full px-2 py-1 text-sm font-semibold text-[var(--coral)]"
      >
        Delete
      </button>
    </li>
  );

  return (
    <div className="px-4 pt-4 pb-4">
      <h2 className="font-display text-2xl font-bold text-[var(--text)]">Her computer</h2>
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
        A little virtual desktop that lives inside {profile.name}. Files and terminal history are
        saved for good — and in chat you can just ask her to save, write, or read files here.
      </p>

      <div className="mt-4 flex flex-wrap gap-1.5" role="tablist" aria-label="Computer sections">
        {subs.map((s) => (
          <button
            key={s.key}
            type="button"
            role="tab"
            aria-selected={sub === s.key}
            onClick={() => setSub(s.key)}
            className={`rounded-full px-3.5 py-2 text-sm font-semibold ${
              sub === s.key
                ? "bg-[var(--accent)] text-[var(--accent-ink)]"
                : "bg-[var(--surface)] text-[var(--text)] ring-1 ring-[var(--border)]"
            }`}
          >
            {s.label}
          </button>
        ))}
      </div>

      {err && <p className="mt-3 text-sm text-[var(--coral)]">{err}</p>}

      {sub === "files" && (
        <div className="mt-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              createFile(newName);
            }}
            className="flex gap-2"
          >
            <label htmlFor="new-file-name" className="sr-only">New file name</label>
            <input
              id="new-file-name"
              {...FIELDS.saveFile.name}
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="New file… e.g. ideas.txt or app.js"
              className="min-w-0 flex-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-[15px] text-[var(--text)] outline-none placeholder:text-[var(--dim)] focus:border-[var(--accent)]"
            />
            <button type="submit" className="shrink-0 rounded-full bg-[var(--accent)] px-5 py-2.5 text-sm font-bold text-[var(--accent-ink)]">
              Create
            </button>
          </form>
          {files.isPending ? (
            <p className="py-8 text-center text-sm text-[var(--dim)]">Loading files…</p>
          ) : fileList.length === 0 ? (
            <p className="mt-6 rounded-2xl bg-[var(--surface2)] px-4 py-4 text-center text-sm text-[var(--dim)]">
              No files yet. Create one above, use the terminal, or ask {profile.name} in chat to
              save something for you.
            </p>
          ) : (
            <ul className="mt-4 flex flex-col gap-2">{fileList.map(fileRow)}</ul>
          )}
        </div>
      )}

      {sub === "code" && (
        <div className="mt-4">
          {fileList.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {fileList.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => openFile(f.id)}
                  aria-pressed={selectedId === f.id}
                  className={`rounded-full px-3 py-1.5 text-xs font-semibold ${
                    selectedId === f.id
                      ? "bg-[var(--accent)] text-[var(--accent-ink)]"
                      : "bg-[var(--surface)] text-[var(--text)] ring-1 ring-[var(--border)]"
                  }`}
                >
                  {f.name}
                </button>
              ))}
            </div>
          )}
          {selectedId == null ? (
            <p className="mt-6 rounded-2xl bg-[var(--surface2)] px-4 py-4 text-center text-sm text-[var(--dim)]">
              Pick a file above to edit it — or create one in the Files tab. Name a file{" "}
              <span className="font-mono font-semibold">something.js</span> and you can run it right
              here.
            </p>
          ) : fileData.isPending ? (
            <p className="py-8 text-center text-sm text-[var(--dim)]">Opening file…</p>
          ) : (
            <div className="mt-3">
              <label htmlFor="editor-name" className="sr-only">File name</label>
              <input
                id="editor-name"
                {...FIELDS.saveFile.name}
                type="text"
                value={editorName}
                onChange={(e) => setEditorName(e.target.value)}
                className="w-full rounded-t-2xl border border-[var(--border)] bg-[var(--surface2)] px-4 py-2 font-mono text-sm font-semibold text-[var(--text)] outline-none focus:border-[var(--accent)]"
              />
              <label htmlFor="editor-content" className="sr-only">File content</label>
              <textarea
                id="editor-content"
                {...FIELDS.saveFile.content}
                value={editorContent}
                onChange={(e) => setEditorContent(e.target.value)}
                rows={8}
                spellCheck={false}
                className="w-full resize-y rounded-b-2xl border border-t-0 border-[var(--border)] bg-[#0e1626] px-4 py-3 font-mono text-[13px] leading-relaxed text-[#d7f0c2] outline-none focus:border-[var(--accent)]"
              />
              <div className="mt-2 flex gap-2">
                <button
                  type="button"
                  onClick={() => saveFile.mutate({ id: selectedId, name: editorName, content: editorContent })}
                  disabled={saveFile.isPending}
                  className="flex-1 rounded-full bg-[var(--accent)] py-2.5 text-[15px] font-bold text-[var(--accent-ink)] disabled:opacity-60"
                >
                  {saveFile.isPending ? "Saving…" : "Save file"}
                </button>
                {isJs && (
                  <button
                    type="button"
                    onClick={() => {
                      if (editorContent.trim().length === 0) {
                        setRunOutput("There's no code to run yet — write some first.");
                      } else {
                        runCode.mutate(editorContent);
                      }
                    }}
                    disabled={runCode.isPending}
                    className="flex-1 rounded-full bg-[var(--surface)] py-2.5 text-[15px] font-bold text-[var(--text)] ring-1 ring-[var(--accent)] disabled:opacity-60"
                  >
                    {runCode.isPending ? "Running…" : "▶ Run JavaScript"}
                  </button>
                )}
              </div>
              {runOutput && (
                <div className="mt-3 rounded-2xl bg-[#0e1626] px-4 py-3">
                  <p className="text-[11px] font-bold tracking-wide text-[#8fb573] uppercase">Output</p>
                  <pre className="mt-1 font-mono text-[13px] leading-relaxed whitespace-pre-wrap text-[#e6f4d7]">{runOutput}</pre>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {sub === "terminal" && (
        <div className="mt-4">
          <div className="flex h-[52vh] flex-col overflow-hidden rounded-2xl bg-[#0e1626] ring-1 ring-[var(--border)]">
            <div className="flex-1 overflow-y-auto px-4 py-3 font-mono text-[13px] leading-relaxed">
              <p className="text-[#8fb573]">
                {profile.name}'s computer — /home/bot. Type <span className="text-white">help</span> and hit Enter.
              </p>
              {termLines.map((l, i) => (
                <div key={i} className="mt-1.5">
                  <p className="text-[#a3e635]">
                    <span className="text-[#7dd3fc]">bot@home:~$</span> {l.cmd}
                  </p>
                  {l.out && <pre className="whitespace-pre-wrap text-[#e6f4d7]">{l.out}</pre>}
                </div>
              ))}
              <div ref={termBottomRef} />
            </div>
            <form onSubmit={submitTerminal} className="flex items-center gap-2 border-t border-white/10 px-3 py-2">
              <span className="font-mono text-[13px] text-[#7dd3fc]">$</span>
              <label htmlFor="terminal-input" className="sr-only">Terminal command</label>
              <input
                id="terminal-input"
                {...FIELDS.terminal.command}
                type="text"
                value={termInput}
                onChange={(e) => setTermInput(e.target.value)}
                placeholder="ls, cat notes.txt, echo hello > hi.txt…"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                className="min-w-0 flex-1 bg-transparent font-mono text-[13px] text-white outline-none placeholder:text-white/35"
              />
              <button type="submit" className="shrink-0 rounded-full bg-[var(--accent)] px-4 py-1.5 text-xs font-bold text-[var(--accent-ink)]">
                Run
              </button>
            </form>
          </div>
          <button
            type="button"
            onClick={() => {
              if (termLines.length > 0) clearHistory.mutate();
            }}
            className="mt-2 text-sm font-semibold text-[var(--dim)]"
          >
            Clear terminal history
          </button>
        </div>
      )}

      {sub === "notes" && (
        <div className="mt-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              createFile(newName.endsWith(".md") || newName.endsWith(".txt") ? newName : `${newName || "note"}.md`);
            }}
            className="flex gap-2"
          >
            <label htmlFor="new-note-name" className="sr-only">New note name</label>
            <input
              id="new-note-name"
              {...FIELDS.saveFile.name}
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="New note name…"
              className="min-w-0 flex-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-[15px] text-[var(--text)] outline-none placeholder:text-[var(--dim)] focus:border-[var(--accent)]"
            />
            <button type="submit" className="shrink-0 rounded-full bg-[var(--accent)] px-5 py-2.5 text-sm font-bold text-[var(--accent-ink)]">
              New note
            </button>
          </form>
          {notes.length === 0 ? (
            <p className="mt-6 rounded-2xl bg-[var(--surface2)] px-4 py-4 text-center text-sm text-[var(--dim)]">
              No notes yet. Notes are just text files — write one here, or ask {profile.name} to
              take a note for you in chat.
            </p>
          ) : (
            <ul className="mt-4 flex flex-col gap-2">{notes.map(fileRow)}</ul>
          )}
        </div>
      )}

      {sub === "work" && (
        <div className="mt-4">
          <p className="text-sm leading-relaxed text-[var(--dim)]">
            Everything {profile.name} has saved from your chats lands here. Try asking her: "Write
            my shopping list in a file called list.txt."
          </p>
          {botFiles.length === 0 ? (
            <p className="mt-4 rounded-2xl bg-[var(--surface2)] px-4 py-4 text-center text-sm text-[var(--dim)]">
              She hasn't saved any work yet.
            </p>
          ) : (
            <ul className="mt-4 flex flex-col gap-2">{botFiles.map(fileRow)}</ul>
          )}
        </div>
      )}
    </div>
  );
}

/* --------------------------------- profile --------------------------------- */

function ProfileView({
  profile,
  voice,
  onVoiceChange,
}: {
  profile: Profile;
  voice: VoiceSettings;
  onVoiceChange: (v: VoiceSettings) => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(profile.name);
  const [avatar, setAvatar] = useState(profile.avatar);
  const [color, setColor] = useState(profile.color);
  const [personality, setPersonality] = useState(profile.personality);
  const [style, setStyle] = useState<string>(profile.style);
  const [instructions, setInstructions] = useState(profile.instructions);
  const [greeting, setGreeting] = useState(profile.greeting);
  const [formError, setFormError] = useState("");
  const [saved, setSaved] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [dangerError, setDangerError] = useState("");
  const [deviceVoices, setDeviceVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [testSpeaking, setTestSpeaking] = useState(false);
  const [exportMsg, setExportMsg] = useState("");

  useEffect(() => {
    if (!("speechSynthesis" in window)) return;
    const load = () => setDeviceVoices(window.speechSynthesis.getVoices());
    load();
    window.speechSynthesis.addEventListener("voiceschanged", load);
    return () => window.speechSynthesis.removeEventListener("voiceschanged", load);
  }, []);

  const femaleOptions = femaleVoiceOptions(deviceVoices);
  const allEnglishOptions = deviceVoices
    .filter((v) => v.lang.toLowerCase().startsWith("en"))
    .sort((a, b) => scoreVoice(b) - scoreVoice(a));
  const pickOptions = femaleOptions.length > 0 ? femaleOptions : allEnglishOptions;

  const save = useMutation({
    mutationFn: () =>
      api.updateProfile({
        name: name.trim(),
        avatar,
        color,
        personality: personality.trim(),
        style: style as "friendly" | "funny" | "serious" | "chill" | "smart" | "custom",
        instructions: instructions.trim(),
        greeting: greeting.trim(),
      }),
    onSuccess: () => {
      setSaved(true);
      setFormError("");
      void queryClient.invalidateQueries({ queryKey: ["bot"] });
    },
    onError: (e) => {
      setSaved(false);
      setFormError(e instanceof Error ? e.message : "Couldn't save. Try again.");
    },
  });

  const resetBot = useMutation({
    mutationFn: () => api.resetBot({}),
    onSuccess: () => {
      setConfirmReset(false);
      void queryClient.invalidateQueries();
    },
    onError: (e) => setDangerError(e instanceof Error ? e.message : "Couldn't reset the bot."),
  });

  const exportAll = useMutation({
    mutationFn: () => api.exportData({}),
    onSuccess: (data) => {
      downloadTextFile(
        `${data.profile.name.replace(/[^\w-]+/g, "-").toLowerCase()}-export.json`,
        JSON.stringify(data, null, 2),
        "application/json",
      );
      setExportMsg("Export downloaded — her brain, memory, files, and every chat in one file.");
    },
    onError: (e) => setExportMsg(e instanceof Error ? e.message : "Export didn't work just then."),
  });

  function submitProfile(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setFormError("Give your bot a name.");
      return;
    }
    setSaved(false);
    save.mutate();
  }

  function pickStyle(value: string) {
    const preset = VOICE_STYLES.find((s) => s.value === value);
    if (!preset) return;
    onVoiceChange({
      ...voice,
      style: value,
      pitch: value === "custom" ? voice.pitch : preset.pitch,
      rate: value === "custom" ? voice.rate : preset.rate,
    });
  }

  function testVoice() {
    setTestSpeaking(true);
    speakText(`Hey, I'm ${name.trim() || profile.name}. This is my voice — smooth, low, and all yours.`, voice, () =>
      setTestSpeaking(false),
    );
    setTimeout(() => setTestSpeaking(false), 6000);
  }

  const inputCls =
    "w-full rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-[15px] text-[var(--text)] outline-none placeholder:text-[var(--dim)] focus:border-[var(--accent)]";
  const labelCls = "font-display text-base font-bold text-[var(--text)]";

  return (
    <div className="px-4 pt-4 pb-4">
      <h2 className="font-display text-2xl font-bold text-[var(--text)]">Build your bot</h2>
      <p className="mt-1 text-sm text-[var(--dim)]">
        Name her, write who she is, set her rules — and tune her voice. Changes apply to the very
        next reply.
      </p>

      <div className="mt-5 flex flex-col items-center">
        <FaceAvatar speaking={testSpeaking} className="h-28 w-28 rounded-full shadow-lg ring-4 ring-[var(--accent)]" />
        <p className="font-display mt-2 text-center text-xl font-bold text-[var(--text)]">
          {name.trim() || "My Bot"}
        </p>
      </div>

      <form onSubmit={submitProfile} className="mt-5 flex flex-col gap-5">
        <div>
          <label htmlFor="bot-name" className={labelCls}>Name</label>
          <input
            id="bot-name"
            {...FIELDS.updateProfile.name}
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Nova, Vex, Lil D…"
            className={`${inputCls} mt-1.5`}
          />
        </div>

        <fieldset>
          <legend className={labelCls}>Chat icon</legend>
          <div className="mt-2 flex flex-wrap gap-2">
            {AVATARS.map((a) => (
              <button
                key={a}
                type="button"
                aria-label={`Pick icon ${a}`}
                aria-pressed={avatar === a}
                onClick={() => setAvatar(a)}
                className={`flex h-11 w-11 items-center justify-center rounded-full bg-[var(--surface)] text-2xl ${
                  avatar === a ? "ring-3 ring-[var(--accent)]" : "ring-1 ring-[var(--border)]"
                }`}
              >
                {a}
              </button>
            ))}
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {COLORS.map((c) => (
              <button
                key={c}
                type="button"
                aria-label={`Pick color ${c}`}
                aria-pressed={color === c}
                onClick={() => setColor(c)}
                className={`h-10 w-10 rounded-full ${
                  color === c ? "ring-3 ring-[var(--text)] ring-offset-2 ring-offset-[var(--bg)]" : ""
                }`}
                style={{ backgroundColor: c }}
              />
            ))}
          </div>
        </fieldset>

        <div>
          <label htmlFor="bot-personality" className={labelCls}>Personality</label>
          <p className="mt-0.5 text-sm text-[var(--dim)]">
            Write who she is, in your own words. This is the biggest part of training her.
          </p>
          <textarea
            id="bot-personality"
            {...FIELDS.updateProfile.personality}
            rows={4}
            value={personality}
            onChange={(e) => setPersonality(e.target.value)}
            placeholder="e.g. You're my straight-talking girl from North Carolina — confident, a little flirty, funny, and you always keep it real with me."
            className={`${inputCls} mt-1.5 resize-none`}
          />
        </div>

        <fieldset>
          <legend className={labelCls}>Speaking tone</legend>
          <div className="mt-2 flex flex-wrap gap-2">
            {STYLES.map((s) => (
              <button
                key={s.value}
                type="button"
                aria-pressed={style === s.value}
                onClick={() => setStyle(s.value)}
                className={`rounded-full px-4 py-2 text-sm font-semibold ${
                  style === s.value
                    ? "bg-[var(--accent)] text-[var(--accent-ink)]"
                    : "bg-[var(--surface)] text-[var(--text)] ring-1 ring-[var(--border)]"
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>
        </fieldset>

        <div>
          <label htmlFor="bot-instructions" className={labelCls}>Custom instructions</label>
          <p className="mt-0.5 text-sm text-[var(--dim)]">
            Standing orders she always follows, no matter what.
          </p>
          <textarea
            id="bot-instructions"
            {...FIELDS.updateProfile.instructions}
            rows={3}
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            placeholder="e.g. Always answer in two sentences or less. Call me D. Never talk about crypto unless I bring it up."
            className={`${inputCls} mt-1.5 resize-none`}
          />
        </div>

        <div>
          <label htmlFor="bot-greeting" className={labelCls}>
            First hello <span className="text-sm font-normal text-[var(--dim)]">(optional)</span>
          </label>
          <textarea
            id="bot-greeting"
            {...FIELDS.updateProfile.greeting}
            rows={2}
            value={greeting}
            onChange={(e) => setGreeting(e.target.value)}
            placeholder="The first thing she says on an empty chat."
            className={`${inputCls} mt-1.5 resize-none`}
          />
        </div>

        {formError && <p className="text-sm text-[var(--coral)]">{formError}</p>}
        {saved && <p className="text-sm font-semibold text-[var(--accent)]">Saved — she's updated.</p>}
        <button
          type="submit"
          disabled={save.isPending}
          className="rounded-full bg-[var(--accent)] py-3 text-base font-bold text-[var(--accent-ink)] disabled:opacity-60"
        >
          {save.isPending ? "Saving…" : "Save my bot"}
        </button>
      </form>

      <section aria-label="Her voice" className="mt-10 border-t border-[var(--border)] pt-5">
        <h3 className="font-display text-lg font-bold text-[var(--text)]">🎙️ Her voice</h3>
        <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
          Her default is <strong>Sultry &amp; Low</strong>: a smooth, low, confident female voice
          in Megan Fox's style — an original device voice in that style, not a recording or clone
          of her. She speaks with your phone's built-in voices, picked and tuned low and slow
          below; tap “Hear her voice” to check how she sounds on this device.
        </p>

        <div className="mt-3 flex flex-wrap gap-2">
          {VOICE_STYLES.map((s) => (
            <button
              key={s.value}
              type="button"
              aria-pressed={voice.style === s.value}
              onClick={() => pickStyle(s.value)}
              className={`rounded-2xl px-4 py-2.5 text-left ${
                voice.style === s.value
                  ? "bg-[var(--accent)] text-[var(--accent-ink)]"
                  : "bg-[var(--surface)] text-[var(--text)] ring-1 ring-[var(--border)]"
              }`}
            >
              <span className="block text-sm font-bold">{s.label}</span>
              <span className={`block text-xs ${voice.style === s.value ? "text-[var(--accent-ink)]/80" : "text-[var(--dim)]"}`}>
                {s.desc}
              </span>
            </button>
          ))}
        </div>

        <div className="mt-4">
          <label htmlFor="voice-pick" className={labelCls}>Female voice</label>
          <select
            id="voice-pick"
            value={voice.voiceURI}
            onChange={(e) => onVoiceChange({ ...voice, voiceURI: e.target.value })}
            className="mt-1.5 w-full rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-[15px] text-[var(--text)] outline-none focus:border-[var(--accent)]"
          >
            <option value="">Auto — best female voice on this device</option>
            {pickOptions.map((v) => (
              <option key={v.voiceURI} value={v.voiceURI}>
                {v.name}
              </option>
            ))}
          </select>
          {femaleOptions.length === 0 && (
            <p className="mt-1 text-xs text-[var(--dim)]">
              This device doesn't label its voices male or female — Auto ranks the most
              female-sounding English ones first, or pick one yourself here and tap “Hear her
              voice” to check it.
            </p>
          )}
        </div>

        <div className="mt-4 grid grid-cols-2 gap-4">
          <div>
            <label htmlFor="voice-rate" className={labelCls}>
              Speed <span className="text-sm font-normal text-[var(--dim)]">{voice.rate.toFixed(2)}×</span>
            </label>
            <input
              id="voice-rate"
              type="range"
              min={0.5}
              max={1.5}
              step={0.05}
              value={voice.rate}
              onChange={(e) => onVoiceChange({ ...voice, style: "custom", rate: Number(e.target.value) })}
              className="mt-2 w-full accent-[var(--accent)]"
            />
          </div>
          <div>
            <label htmlFor="voice-pitch" className={labelCls}>
              Pitch <span className="text-sm font-normal text-[var(--dim)]">{voice.pitch.toFixed(2)}</span>
            </label>
            <input
              id="voice-pitch"
              type="range"
              min={0.5}
              max={1.5}
              step={0.05}
              value={voice.pitch}
              onChange={(e) => onVoiceChange({ ...voice, style: "custom", pitch: Number(e.target.value) })}
              className="mt-2 w-full accent-[var(--accent)]"
            />
          </div>
        </div>

        <div className="mt-4 flex items-center justify-between gap-3 rounded-2xl bg-[var(--surface)] px-4 py-3 ring-1 ring-[var(--border)]">
          <div>
            <p className="text-[15px] font-semibold text-[var(--text)]">Read replies out loud</p>
            <p className="text-xs text-[var(--dim)]">She speaks every reply automatically in text chat</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={voice.autoRead}
            aria-label="Read replies out loud automatically"
            onClick={() => onVoiceChange({ ...voice, autoRead: !voice.autoRead })}
            className={`relative h-8 w-14 shrink-0 rounded-full transition-colors ${voice.autoRead ? "bg-[var(--accent)]" : "bg-[var(--border)]"}`}
          >
            <span className={`absolute top-1 h-6 w-6 rounded-full bg-white shadow transition-all ${voice.autoRead ? "left-7" : "left-1"}`} />
          </button>
        </div>

        <button
          type="button"
          onClick={testVoice}
          className="mt-3 w-full rounded-full bg-[var(--accent)] py-2.5 text-[15px] font-bold text-[var(--accent-ink)]"
        >
          {testSpeaking ? "🔊 She's talking…" : "🔊 Hear her voice"}
        </button>
      </section>

      <section aria-label="Export" className="mt-10 border-t border-[var(--border)] pt-5">
        <h3 className="font-display text-lg font-bold text-[var(--text)]">Take her with you</h3>
        <p className="mt-1 text-sm text-[var(--dim)]">
          One file with everything: her personality, knowledge base, memories, computer files, and
          every chat.
        </p>
        <button
          type="button"
          onClick={() => exportAll.mutate()}
          disabled={exportAll.isPending}
          className="mt-3 w-full rounded-full border border-[var(--border)] bg-[var(--surface)] py-2.5 text-[15px] font-semibold text-[var(--text)] disabled:opacity-60"
        >
          {exportAll.isPending ? "Packing…" : "⬇ Export everything (JSON)"}
        </button>
        {exportMsg && <p className="mt-2 text-sm text-[var(--dim)]">{exportMsg}</p>}
      </section>

      <section aria-label="Start over" className="mt-10 border-t border-[var(--border)] pt-5">
        <h3 className="font-display text-lg font-bold text-[var(--text)]">Start over</h3>
        {dangerError && <p className="mt-2 text-sm text-[var(--coral)]">{dangerError}</p>}
        <button
          type="button"
          onClick={() => {
            if (confirmReset) resetBot.mutate();
            else setConfirmReset(true);
          }}
          className="mt-3 w-full rounded-full bg-[var(--coral)] px-4 py-2.5 text-[15px] font-bold text-white"
        >
          {confirmReset
            ? "Tap again — wipe name, training, memory, files, and chats?"
            : "Reset bot to brand new"}
        </button>
      </section>
    </div>
  );
}

function LockScreen({ onUnlocked }: { onUnlocked: () => void }) {
  const [passcode, setPasscode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ passcode }),
      });
      const body = (await response.json()) as { error?: string };
      if (!response.ok) {
        setError(body.error || "That passcode is wrong.");
        return;
      }
      setPasscode("");
      onUnlocked();
    } catch {
      setError("Can't reach the server.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen flex-col justify-center bg-[var(--bg)] px-6">
      <div className="mx-auto w-full max-w-sm">
        <p className="text-center text-5xl" aria-hidden="true">🤖✨</p>
        <h1 className="font-display mt-3 text-center text-3xl font-semibold text-[var(--text)]">Personal Agent</h1>
        <p className="mt-2 text-center text-sm text-[var(--dim)]">Enter the owner passcode to open the chat 🦾💬</p>
        <form onSubmit={(event) => void submit(event)} className="mt-6">
          <label htmlFor="passcode" className="sr-only">Passcode</label>
          <input
            id="passcode"
            type="password"
            autoComplete="current-password"
            value={passcode}
            onChange={(event) => setPasscode(event.target.value)}
            className="w-full rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-[16px] text-[var(--text)] outline-none focus:border-[var(--accent)]"
          />
          {error ? <p className="mt-2 text-sm text-[var(--coral)]">{error}</p> : null}
          <button
            type="submit"
            disabled={busy || passcode.length === 0}
            className="mt-3 w-full rounded-full bg-[var(--accent)] py-3 text-[15px] font-bold text-[var(--accent-ink)] disabled:opacity-60"
          >
            {busy ? "Checking…" : "Unlock"}
          </button>
        </form>
        <div className="mt-8">
          <InstallAppButton prominent />
        </div>
      </div>
    </div>
  );
}

/* ----------------------------------- app ----------------------------------- */

type Tab = "chat" | "train" | "memory" | "computer" | "profile";
type Mode = "text" | "voice" | "video";

type ScheduleItem = {
  id: number;
  title: string;
  prompt: string;
  status: string;
  kind: string;
  timezone: string;
  dailyTime: string | null;
  intervalMinutes: number | null;
  nextRunAt: string | null;
  lastOutput: string | null;
};

async function scheduleRequest(path: string, init?: RequestInit) {
  const response = await fetch(path, {
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  const body = (await response.json()) as { error?: string; schedules?: ScheduleItem[]; schedule?: ScheduleItem };
  if (!response.ok) throw new Error(body.error || "That didn't work.");
  return body;
}

function whenLabel(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function SchedulesModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [kind, setKind] = useState<"once" | "interval" | "daily">("once");
  const [runAt, setRunAt] = useState("");
  const [intervalMinutes, setIntervalMinutes] = useState("30");
  const [dailyTime, setDailyTime] = useState("08:30");
  const [timezone, setTimezone] = useState("America/New_York");
  const [error, setError] = useState("");
  const schedules = useQuery({
    queryKey: ["schedules"],
    queryFn: () => scheduleRequest("/api/schedules"),
    enabled: open,
  });

  async function create(event: FormEvent) {
    event.preventDefault();
    setError("");
    try {
      await scheduleRequest("/api/schedules", {
        method: "POST",
        body: JSON.stringify({
          title,
          prompt,
          kind,
          timezone,
          runAt: kind === "once" && runAt ? new Date(runAt).toISOString() : undefined,
          intervalMinutes: kind === "interval" ? Number(intervalMinutes) : undefined,
          dailyTime: kind === "daily" ? dailyTime : undefined,
        }),
      });
      setTitle("");
      setPrompt("");
      setRunAt("");
      await queryClient.invalidateQueries({ queryKey: ["schedules"] });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That didn't work.");
    }
  }

  async function act(id: number, action: "pause" | "resume" | "delete") {
    setError("");
    try {
      if (action === "delete") await scheduleRequest(`/api/schedules/${id}`, { method: "DELETE" });
      else await scheduleRequest(`/api/schedules/${id}/${action}`, { method: "POST", body: "{}" });
      await queryClient.invalidateQueries({ queryKey: ["schedules"] });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That didn't work.");
    }
  }

  if (!open) return null;
  const rows = schedules.data?.schedules ?? [];
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center">
      <div className="flex max-h-[min(40rem,92dvh)] w-full max-w-lg flex-col rounded-t-3xl bg-[var(--surface)] sm:rounded-3xl">
        <div className="flex items-center gap-2 px-4 pt-4 pb-2">
          <span className="text-xl" aria-hidden="true">⏰</span>
          <h2 className="flex-1 text-lg font-semibold">Schedules</h2>
          <button type="button" aria-label="Close schedules" onClick={onClose} className="rounded-full px-3 py-1 text-sm text-[var(--dim)]">
            ✕
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
          <form onSubmit={create} className="space-y-2 rounded-2xl bg-[var(--bg)] p-3">
            <input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="Name"
              aria-label="Schedule name"
              className="w-full rounded-xl bg-[var(--surface)] px-3 py-2 text-sm"
            />
            <textarea
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder="What should the bot do?"
              aria-label="Schedule prompt"
              rows={3}
              className="w-full rounded-xl bg-[var(--surface)] px-3 py-2 text-sm"
            />
            <div className="flex flex-wrap gap-2">
              {(["once", "interval", "daily"] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={kind === value}
                  onClick={() => setKind(value)}
                  className={`rounded-full px-3 py-1 text-xs font-semibold ${kind === value ? "bg-[var(--accent)] text-[var(--accent-ink)]" : "bg-[var(--surface)] text-[var(--dim)]"}`}
                >
                  {value === "once" ? "Once" : value === "interval" ? "Every" : "Daily"}
                </button>
              ))}
            </div>
            {kind === "once" ? (
              <input type="datetime-local" aria-label="Run at" value={runAt} onChange={(event) => setRunAt(event.target.value)} className="w-full rounded-xl bg-[var(--surface)] px-3 py-2 text-sm" />
            ) : null}
            {kind === "interval" ? (
              <input
                inputMode="numeric"
                aria-label="Interval minutes"
                placeholder="Minutes"
                value={intervalMinutes}
                onChange={(event) => setIntervalMinutes(event.target.value)}
                className="w-full rounded-xl bg-[var(--surface)] px-3 py-2 text-sm"
              />
            ) : null}
            {kind === "daily" ? (
              <div className="flex gap-2">
                <input type="time" aria-label="Daily time" value={dailyTime} onChange={(event) => setDailyTime(event.target.value)} className="rounded-xl bg-[var(--surface)] px-3 py-2 text-sm" />
                <input aria-label="Timezone" value={timezone} onChange={(event) => setTimezone(event.target.value)} className="min-w-0 flex-1 rounded-xl bg-[var(--surface)] px-3 py-2 text-sm" />
              </div>
            ) : null}
            {error ? <p className="text-xs text-[var(--coral)]">{error}</p> : null}
            <button type="submit" className="rounded-full bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--accent-ink)]">
              ⏰ Save
            </button>
          </form>
          <ul className="mt-3 flex flex-col gap-2">
            {schedules.isPending ? <li className="text-sm text-[var(--dim)]">Loading…</li> : null}
            {rows.length === 0 && !schedules.isPending ? <li className="text-sm text-[var(--dim)]">No reminders yet.</li> : null}
            {rows.map((row) => (
              <li key={row.id} className="rounded-2xl border border-[var(--border)] px-3 py-2">
                <p className="text-sm font-semibold">{row.title}</p>
                <p className="text-xs text-[var(--dim)]">
                  {row.kind === "daily" ? `Daily ${row.dailyTime ?? ""} ${row.timezone}` : row.kind === "interval" ? `Every ${row.intervalMinutes ?? "?"} min` : "Once"} · {row.status} · {whenLabel(row.nextRunAt)}
                </p>
                <p className="mt-1 line-clamp-2 text-xs text-[var(--text)]">{row.prompt}</p>
                {row.lastOutput ? <p className="mt-1 line-clamp-3 text-xs text-[var(--dim)]">Last: {row.lastOutput}</p> : null}
                <div className="mt-2 flex gap-2">
                  {row.status === "paused" ? (
                    <button type="button" onClick={() => void act(row.id, "resume")} className="rounded-full bg-[var(--surface2)] px-3 py-1 text-xs font-semibold">
                      Resume
                    </button>
                  ) : row.status === "active" ? (
                    <button type="button" onClick={() => void act(row.id, "pause")} className="rounded-full bg-[var(--surface2)] px-3 py-1 text-xs font-semibold">
                      Pause
                    </button>
                  ) : null}
                  <button type="button" onClick={() => void act(row.id, "delete")} className="rounded-full px-3 py-1 text-xs font-semibold text-[var(--coral)]">
                    Delete
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}

function AppSidebar({
  tab,
  onTab,
  threadId,
  onSelectThread,
  onLook,
  onSchedules,
  theme,
  onToggleTheme,
  onNavigate,
}: {
  tab: Tab;
  onTab: (tab: Tab) => void;
  threadId: number | null;
  onSelectThread: (id: number) => void;
  onLook: () => void;
  onSchedules: () => void;
  theme: "dark" | "light";
  onToggleTheme: () => void;
  onNavigate?: () => void;
}) {
  function go(next: Tab) {
    onTab(next);
    onNavigate?.();
  }
  const itemClass = (current: boolean) =>
    `flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left text-sm font-semibold ${
      current ? "bg-[var(--surface2)] text-[var(--text)]" : "text-[var(--dim)]"
    }`;
  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--surface)]">
      <div className="flex items-center gap-2 px-4 pt-4 pb-1">
        <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[var(--bg)] text-xl" aria-hidden="true">🤖</span>
        <p className="text-sm font-semibold text-[var(--text)]">Personal Agent</p>
      </div>
      <ThreadsDrawer
        embedded
        activeThreadId={threadId}
        onSelect={(id) => {
          onSelectThread(id);
          onTab("chat");
          onNavigate?.();
        }}
        onClose={() => onNavigate?.()}
      />
      <div className="space-y-0.5 border-t border-[var(--border)] p-2">
        <button type="button" aria-current={tab === "chat" ? "page" : undefined} onClick={() => go("chat")} className={itemClass(tab === "chat")}>
          <span aria-hidden="true">💬</span> Chat
        </button>
        <LookListenButton onClick={() => { onLook(); onNavigate?.(); }} />
        <button type="button" onClick={() => { onSchedules(); onNavigate?.(); }} className={itemClass(false)}>
          <span aria-hidden="true">⏰</span> Schedules
        </button>
        <button type="button" aria-current={tab === "memory" ? "page" : undefined} onClick={() => go("memory")} className={itemClass(tab === "memory")}>
          <span aria-hidden="true">🧠</span> Memory
        </button>
        <button type="button" aria-current={tab === "train" ? "page" : undefined} onClick={() => go("train")} className={itemClass(tab === "train")}>
          <span aria-hidden="true">📚</span> Training
        </button>
        <button type="button" aria-current={tab === "computer" ? "page" : undefined} onClick={() => go("computer")} className={itemClass(tab === "computer")}>
          <span aria-hidden="true">💻</span> Computer
        </button>
        <button type="button" aria-current={tab === "profile" ? "page" : undefined} onClick={() => go("profile")} className={itemClass(tab === "profile")}>
          <span aria-hidden="true">⚙️</span> Settings
        </button>
        <button type="button" onClick={onToggleTheme} className={itemClass(false)}>
          <span aria-hidden="true">{theme === "dark" ? "☀️" : "🌙"}</span>
          {theme === "dark" ? "Light theme" : "Dark theme"}
        </button>
        <div className="px-1 pt-1">
          <InstallAppButton prominent />
        </div>
      </div>
    </div>
  );
}

export function App() {
  const [tab, setTab] = useState<Tab>("chat");
  const [lookOpen, setLookOpen] = useState(false);
  const [schedulesOpen, setSchedulesOpen] = useState(false);
  const [reviewKey, setReviewKey] = useState<string | null>(null);
  const [navOpen, setNavOpen] = useState(false);
  const [theme, setTheme] = useState<"dark" | "light">(() => {
    try {
      return localStorage.getItem("pab-theme") === "light" ? "light" : "dark";
    } catch {
      return "dark";
    }
  });
  const [mode, setMode] = useState<Mode>("text");
  const [threadId, setThreadId] = useState<number | null>(null);
  const [voice, setVoice] = useState<VoiceSettings>(() => {
    try {
      const raw = localStorage.getItem("personal-bot-voice");
      if (raw) return { ...DEFAULT_VOICE, ...(JSON.parse(raw) as Partial<VoiceSettings>) };
    } catch {
      /* start with defaults */
    }
    return DEFAULT_VOICE;
  });

  useEffect(() => {
    try {
      localStorage.setItem("personal-bot-voice", JSON.stringify(voice));
    } catch {
      /* storage unavailable */
    }
  }, [voice]);

  // Warm the device voice list up front so her first spoken reply already
  // uses her female voice instead of the device default.
  useEffect(() => {
    primeVoices();
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem("pab-theme", theme);
    } catch {
      /* storage unavailable */
    }
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "light" ? "#f6f6f8" : "#0b0b0d");
  }, [theme]);

  const auth = useQuery({
    queryKey: ["auth"],
    queryFn: async () => {
      const response = await fetch("/auth/status");
      if (!response.ok) throw new Error("Couldn't check the lock.");
      return (await response.json()) as { required: boolean; ok: boolean };
    },
  });
  const locked = auth.data?.required === true && auth.data.ok === false;
  const bot = useQuery({
    queryKey: ["bot"],
    queryFn: () => api.getBot({}),
    enabled: auth.data != null && !locked,
  });
  const profile = bot.data?.profile;

  // Voice and video modes need an active thread even if text chat never opened.
  const threadsQ = useQuery({
    queryKey: ["threads", ""],
    queryFn: () => api.listThreads({ query: "" }),
    enabled: bot.data != null,
  });
  useEffect(() => {
    if (threadId == null && threadsQ.data && threadsQ.data.threads.length > 0) {
      const first = threadsQ.data.threads[0];
      if (first) setThreadId(first.id);
    }
  }, [threadId, threadsQ.data]);
  const trainedCount = (bot.data?.noteCount ?? 0) + (bot.data?.exampleCount ?? 0);

  const modes: { key: Mode; label: string }[] = [
    { key: "text", label: "💬 Text" },
    { key: "voice", label: "🎙️ Voice" },
    { key: "video", label: "📹 Video" },
  ];

  if (locked) {
    return (
      <LockScreen
        onUnlocked={() => {
          void auth.refetch();
        }}
      />
    );
  }

  const sidebar = (
    <AppSidebar
      tab={tab}
      onTab={setTab}
      threadId={threadId}
      onSelectThread={setThreadId}
      onLook={() => setLookOpen(true)}
      onSchedules={() => setSchedulesOpen(true)}
      theme={theme}
      onToggleTheme={() => setTheme((current) => (current === "dark" ? "light" : "dark"))}
      onNavigate={() => setNavOpen(false)}
    />
  );
  const chatColumn = tab === "chat" && mode === "text" && Boolean(profile);

  return (
    <div className="flex h-dvh bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <aside className="hidden h-dvh w-72 shrink-0 border-r border-[var(--border)] md:flex">{sidebar}</aside>
      {navOpen ? (
        <div className="fixed inset-0 z-40 flex md:hidden">
          <div className="h-full w-[min(20rem,88vw)] shadow-2xl">{sidebar}</div>
          <button type="button" aria-label="Close menu" className="flex-1 bg-black/60" onClick={() => setNavOpen(false)} />
        </div>
      ) : null}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex shrink-0 items-center gap-2 border-b border-[var(--border)] bg-[var(--bg)] px-3 py-2 pt-safe">
          <button
            type="button"
            className="flex h-10 w-10 items-center justify-center rounded-full text-lg md:hidden"
            aria-label="Open chats"
            onClick={() => setNavOpen(true)}
          >
            ☰
          </button>
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--surface2)] text-lg" aria-hidden="true">🤖</span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-base font-semibold leading-tight">{profile?.name ?? "Personal Agent"}</p>
            <p className="truncate text-xs text-[var(--dim)]">
              {tab === "chat" && threadsQ.data?.threads.find((thread) => thread.id === threadId)?.title
                ? threadsQ.data.threads.find((thread) => thread.id === threadId)?.title
                : !profile
                  ? "🤖✨ Warming up…"
                  : trainedCount === 0 && (bot.data?.memoryCount ?? 0) === 0
                    ? "Brand new 🦾 knows nothing yet"
                    : `${trainedCount} taught · ${bot.data?.memoryCount ?? 0} memories`}
            </p>
          </div>
          {tab === "chat" && profile ? (
            <div className="flex gap-1" role="tablist" aria-label="Chat mode">
              {modes.map((m) => (
                <button
                  key={m.key}
                  type="button"
                  role="tab"
                  aria-selected={mode === m.key}
                  aria-label={m.key}
                  onClick={() => setMode(m.key)}
                  className={`rounded-full px-2.5 py-1 text-sm ${
                    mode === m.key ? "bg-[var(--accent)] text-[var(--accent-ink)]" : "text-[var(--dim)]"
                  }`}
                >
                  {m.key === "text" ? "💬" : m.key === "voice" ? "🎙️" : "📹"}
                </button>
              ))}
            </div>
          ) : null}
          <button
            type="button"
            aria-label="Schedules"
            onClick={() => setSchedulesOpen(true)}
            className="flex h-10 w-10 items-center justify-center rounded-full text-lg"
          >
            ⏰
          </button>
          <button
            type="button"
            aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            onClick={() => setTheme((current) => (current === "dark" ? "light" : "dark"))}
            className="flex h-10 w-10 items-center justify-center rounded-full text-lg"
          >
            {theme === "dark" ? "☀️" : "🌙"}
          </button>
        </header>
        <SchedulesModal open={schedulesOpen} onClose={() => setSchedulesOpen(false)} />
        <PendingObservationBanner
          hidden={lookOpen}
          onReview={(sessionKey) => {
            setReviewKey(sessionKey);
            setLookOpen(true);
          }}
        />
        <main className={chatColumn ? "flex min-h-0 flex-1 flex-col overflow-hidden" : "min-h-0 flex-1 overflow-y-auto"}>
          {bot.isPending || auth.isPending ? (
            <p className="py-16 text-center text-sm text-[var(--dim)]">🤖✨ Warming up…</p>
          ) : bot.error || !profile ? (
            <div className="px-4 py-16 text-center">
              <p className="text-sm text-[var(--dim)]">🤖 Couldn't load. 💬</p>
              <button
                type="button"
                onClick={() => void bot.refetch()}
                className="mt-3 rounded-full bg-[var(--accent)] px-5 py-2 text-sm font-semibold text-[var(--accent-ink)]"
              >
                Try again
              </button>
            </div>
          ) : tab === "chat" ? (
            mode === "voice" ? (
              <VoiceView profile={profile} voice={voice} threadId={threadId} />
            ) : (
              <ChatView
                profile={profile}
                trainedCount={trainedCount}
                voice={voice}
                threadId={threadId}
                onSelectThread={setThreadId}
              />
            )
          ) : tab === "train" ? (
            <div className="mx-auto w-full max-w-2xl px-1 pb-8">
              <TrainView profile={profile} />
            </div>
          ) : tab === "memory" ? (
            <div className="mx-auto w-full max-w-2xl px-1 pb-8">
              <MemoryView profile={profile} onToggleLearn={() => {}} />
            </div>
          ) : tab === "computer" ? (
            <div className="mx-auto w-full max-w-2xl px-1 pb-8">
              <ComputerView profile={profile} />
            </div>
          ) : (
            <div className="mx-auto w-full max-w-2xl px-1 pb-8">
              <ProfileView profile={profile} voice={voice} onVoiceChange={setVoice} />
            </div>
          )}
        </main>
      </div>

      {mode === "video" && tab === "chat" && profile && (
        <VideoView
          profile={profile}
          voice={voice}
          threadId={threadId}
          onClose={() => setMode("text")}
        />
      )}

      <LookListen
        open={lookOpen}
        reviewKey={reviewKey}
        onClose={() => {
          setLookOpen(false);
          setReviewKey(null);
        }}
      />
    </div>
  );
}
