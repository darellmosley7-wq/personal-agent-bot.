import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

type Frame = { at: number; image: string };
type Cue = { at: number; text: string };
type Phase = "choose" | "learning" | "review";

type SpeechResult = { isFinal: boolean; 0: { transcript: string } };
type Recognizer = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  onresult: ((event: { resultIndex: number; results: ArrayLike<SpeechResult> }) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
};

function speechCtor(): (new () => Recognizer) | null {
  const host = window as Window & {
    SpeechRecognition?: new () => Recognizer;
    webkitSpeechRecognition?: new () => Recognizer;
  };
  return host.SpeechRecognition ?? host.webkitSpeechRecognition ?? null;
}

function screenShareSupported(): boolean {
  return typeof navigator.mediaDevices?.getDisplayMedia === "function";
}

function onAndroid(): boolean {
  return /Android/i.test(navigator.userAgent);
}

type Observation = {
  sessionKey: string;
  status: "open" | "ready";
  transcript: string;
  cues: Cue[];
  frames: Frame[];
};

type NativeAgent = {
  startLookListen: () => void;
  stopLookListen: () => void;
  pauseLookListen: () => void;
  state: () => string;
  sessionKey: () => string;
};

function nativeAgent(): NativeAgent | null {
  const host = window as Window & { PersonalAgent?: Partial<NativeAgent> };
  const agent = host.PersonalAgent;
  if (!agent || typeof agent.startLookListen !== "function" || typeof agent.stopLookListen !== "function") return null;
  return {
    startLookListen: () => agent.startLookListen?.(),
    stopLookListen: () => agent.stopLookListen?.(),
    pauseLookListen: () => agent.pauseLookListen?.(),
    state: () => (typeof agent.state === "function" ? agent.state() : "idle"),
    sessionKey: () => (typeof agent.sessionKey === "function" ? agent.sessionKey() : ""),
  };
}

async function fetchObservations(): Promise<Observation[]> {
  const response = await fetch("/api/observe", { headers: { accept: "application/json" }, credentials: "same-origin" });
  if (!response.ok) return [];
  const body = (await response.json()) as { observations?: Observation[] };
  return body.observations ?? [];
}

async function discardObservation(sessionKey: string): Promise<void> {
  await fetch("/api/observe", {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ sessionKey }),
  });
}

function emitReady(event: string) {
  window.dispatchEvent(new CustomEvent("personal-agent-observe", { detail: event }));
}

if (typeof window !== "undefined") {
  const host = window as Window & { personalAgentLookListenEvent?: (event: string) => void };
  host.personalAgentLookListenEvent = (event: string) => emitReady(event);
}

function resizeToJpeg(source: CanvasImageSource, width: number, height: number): string | null {
  const canvas = document.createElement("canvas");
  const targetW = 320;
  const targetH = Math.max(1, Math.round((height * targetW) / Math.max(width, 1)));
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(source, 0, 0, targetW, targetH);
  return canvas.toDataURL("image/jpeg", 0.6);
}

export function LookListenButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left text-sm font-semibold text-[var(--text)] hover:bg-[var(--surface2)]"
    >
      <span aria-hidden="true">👀</span>
      Look & Listen
    </button>
  );
}

export function LearnedTaskList() {
  const queryClient = useQueryClient();
  const tasks = useQuery({ queryKey: ["learned-tasks"], queryFn: () => api.listLearnedTasks({}) });
  const [editing, setEditing] = useState<number | null>(null);
  const [title, setTitle] = useState("");
  const [steps, setSteps] = useState("");
  const [transcript, setTranscript] = useState("");
  const remove = useMutation({
    mutationFn: (id: number) => api.deleteLearnedTask({ id }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["learned-tasks"] });
      void queryClient.invalidateQueries({ queryKey: ["training"] });
      void queryClient.invalidateQueries({ queryKey: ["bot"] });
    },
  });
  const update = useMutation({
    mutationFn: (id: number) =>
      api.updateLearnedTask({
        id,
        title,
        steps: steps.split("\n").map((line) => line.trim()).filter(Boolean),
        transcript,
      }),
    onSuccess: () => {
      setEditing(null);
      void queryClient.invalidateQueries({ queryKey: ["learned-tasks"] });
      void queryClient.invalidateQueries({ queryKey: ["training"] });
    },
  });
  const list = tasks.data?.tasks ?? [];
  if (tasks.isPending) return null;
  return (
    <section aria-label="Learned tasks" className="mt-6">
      <h3 className="font-display text-lg font-bold text-[var(--text)]">Learned tasks</h3>
      <p className="mt-0.5 text-sm text-[var(--dim)]">
        Step-by-step tasks from Look & Listen. Chat can walk through them when you ask how to do something.
      </p>
      {list.length === 0 ? (
        <p className="mt-3 rounded-2xl border border-dashed border-[var(--border)] px-4 py-4 text-sm text-[var(--dim)]">
          None yet. Tap Look & Listen, do the task, then save it here.
        </p>
      ) : (
        <ul className="mt-3 space-y-3">
          {list.map((task) => (
            <li key={task.id} className="rounded-2xl bg-[var(--surface)] px-4 py-3 ring-1 ring-[var(--border)]">
              {editing === task.id ? (
                <form
                  className="space-y-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    update.mutate(task.id);
                  }}
                >
                  <input value={title} onChange={(event) => setTitle(event.target.value)} aria-label="Task title" className="w-full rounded-xl border border-[var(--border)] px-3 py-2 text-sm" />
                  <textarea value={steps} onChange={(event) => setSteps(event.target.value)} aria-label="Steps, one per line" rows={5} className="w-full rounded-xl border border-[var(--border)] px-3 py-2 text-sm" />
                  <textarea value={transcript} onChange={(event) => setTranscript(event.target.value)} aria-label="Narration" rows={3} className="w-full rounded-xl border border-[var(--border)] px-3 py-2 text-sm" />
                  <div className="flex gap-2">
                    <button type="submit" className="rounded-full bg-[var(--accent)] px-3 py-1.5 text-sm font-bold text-[var(--accent-ink)]">Save</button>
                    <button type="button" onClick={() => setEditing(null)} className="rounded-full px-3 py-1.5 text-sm text-[var(--dim)]">Cancel</button>
                  </div>
                </form>
              ) : (
                <>
                  <div className="flex items-start justify-between gap-2">
                    <p className="font-semibold text-[var(--text)]">{task.title}</p>
                    <span className="flex shrink-0 gap-1">
                      <button
                        type="button"
                        className="text-sm font-semibold text-[var(--accent)]"
                        onClick={() => {
                          setEditing(task.id);
                          setTitle(task.title);
                          setSteps(task.steps.join("\n"));
                          setTranscript(task.transcript);
                        }}
                      >
                        Edit
                      </button>
                      <button type="button" className="text-sm font-semibold text-[var(--coral)]" onClick={() => remove.mutate(task.id)}>
                        Delete
                      </button>
                    </span>
                  </div>
                  <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-[var(--text)]">
                    {task.steps.map((step) => (
                      <li key={step}>{step}</li>
                    ))}
                  </ol>
                  {task.frames.length > 0 ? (
                    <div className="mt-2 flex gap-2 overflow-x-auto">
                      {task.frames.map((frame) => (
                        <img key={`${task.id}-${frame.at}`} src={frame.image} alt="" className="h-16 w-24 shrink-0 rounded-lg object-cover" />
                      ))}
                    </div>
                  ) : null}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function PendingObservationBanner({
  hidden,
  onReview,
}: {
  hidden?: boolean;
  onReview: (sessionKey: string) => void;
}) {
  const [ready, setReady] = useState<Observation | null>(null);
  const [live, setLive] = useState(false);

  useEffect(() => {
    let stop = false;
    const tick = async () => {
      const native = nativeAgent();
      const state = native?.state() ?? "idle";
      if (!stop) setLive(state === "running" || state === "paused");
      try {
        const rows = await fetchObservations();
        if (!stop) setReady(rows.find((row) => row.status === "ready") ?? null);
      } catch {
        if (!stop) setReady(null);
      }
    };
    const onEvent = () => void tick();
    void tick();
    const id = window.setInterval(() => void tick(), 4000);
    window.addEventListener("personal-agent-observe", onEvent);
    window.addEventListener("focus", onEvent);
    return () => {
      stop = true;
      window.clearInterval(id);
      window.removeEventListener("personal-agent-observe", onEvent);
      window.removeEventListener("focus", onEvent);
    };
  }, []);

  if (hidden || (!ready && !live)) return null;
  if (!ready) {
    return (
      <p className="mx-4 mb-3 rounded-2xl bg-[#fff1f2] px-4 py-3 text-sm text-[#9f1239]">
        Look & Listen is on. Use the notification to pause or stop. Nothing is saved until you review it.
      </p>
    );
  }
  const count = ready.frames.length;
  return (
    <button
      type="button"
      onClick={() => onReview(ready.sessionKey)}
      className="mx-4 mb-3 rounded-2xl bg-[#fff7ed] px-4 py-3 text-left text-sm text-[#9a3412] ring-1 ring-[#fed7aa]"
    >
      <span className="font-bold">A Look & Listen session is waiting.</span>
      <span className="mt-0.5 block">
        {count} screenshot{count === 1 ? "" : "s"} captured. Nothing is saved until you review it.
      </span>
    </button>
  );
}

export function LookListen({
  open,
  onClose,
  reviewKey,
}: {
  open: boolean;
  onClose: () => void;
  reviewKey?: string | null;
}) {
  const queryClient = useQueryClient();
  const [phase, setPhase] = useState<Phase>("choose");
  const [learning, setLearning] = useState(false);
  const [mode, setMode] = useState<"screen" | "narrate">("narrate");
  const [notice, setNotice] = useState("");
  const [live, setLive] = useState("");
  const [typed, setTyped] = useState("");
  const [title, setTitle] = useState("");
  const [stepsText, setStepsText] = useState("");
  const [transcript, setTranscript] = useState("");
  const [frames, setFrames] = useState<Frame[]>([]);
  const [source, setSource] = useState<"narration" | "vision">("narration");
  const [error, setError] = useState("");
  const cues = useRef<Cue[]>([]);
  const framesRef = useRef<Frame[]>([]);
  const startedAt = useRef(0);
  const stopRef = useRef<(() => void) | null>(null);
  const reviewedKey = useRef<string | null>(null);
  const openRef = useRef(open);
  const learningRef = useRef(learning);
  openRef.current = open;
  learningRef.current = learning;
  const screenOk = screenShareSupported();
  const android = onAndroid();
  const native = nativeAgent();

  useEffect(() => {
    return () => stopRef.current?.();
  }, []);

  async function openReview(obs: Observation) {
    if (reviewedKey.current === obs.sessionKey) return;
    reviewedKey.current = obs.sessionKey;
    stopRef.current?.();
    setLearning(false);
    setError("");
    cues.current = obs.cues;
    framesRef.current = obs.frames;
    try {
      const draft = await api.prepareLearnedTask({
        transcript: obs.transcript,
        cues: obs.cues,
        frames: obs.frames,
      });
      setTitle(draft.title);
      setStepsText(draft.steps.join("\n"));
      setTranscript(draft.transcript);
      setFrames(draft.frames);
      setSource(draft.source);
    } catch (cause) {
      setTitle(obs.cues[0]?.text.slice(0, 80) || "Learned task");
      setStepsText(obs.cues.map((cue) => cue.text).join("\n"));
      setTranscript(obs.transcript);
      setFrames(obs.frames);
      setSource("narration");
      setError(cause instanceof Error ? cause.message : "The draft used your notes only.");
    }
    setPhase("review");
  }

  async function waitForReady(): Promise<Observation | null> {
    const key = nativeAgent()?.sessionKey() ?? "";
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const rows = await fetchObservations();
      const match = (key ? rows.find((row) => row.sessionKey === key) : undefined) ?? rows.find((row) => row.status === "ready");
      if (match?.status === "ready") return match;
      await new Promise((resolve) => window.setTimeout(resolve, 500));
    }
    return null;
  }

  function beginNative() {
    setError("");
    setNotice("");
    cues.current = [];
    framesRef.current = [];
    setFrames([]);
    setLive("");
    reviewedKey.current = null;
    startedAt.current = Date.now();
    setMode("screen");
    setLearning(true);
    setPhase("learning");
    nativeAgent()?.startLookListen();
  }

  useEffect(() => {
    if (!learning || !nativeAgent()) return;
    let stop = false;
    const tick = async () => {
      const key = nativeAgent()?.sessionKey() ?? "";
      const rows = await fetchObservations();
      const obs = (key ? rows.find((row) => row.sessionKey === key) : undefined) ?? rows.find((row) => row.status === "open");
      if (stop || !obs) return;
      cues.current = obs.cues;
      framesRef.current = obs.frames;
      setLive(obs.cues.map((cue) => cue.text).join("\n"));
      setFrames(obs.frames);
      if (obs.status === "ready") {
        stop = true;
        await openReview(obs);
      }
    };
    void tick();
    const id = window.setInterval(() => void tick(), 2000);
    return () => {
      stop = true;
      window.clearInterval(id);
    };
  }, [learning]);

  useEffect(() => {
    const onEvent = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      if (detail === "denied") {
        stopRef.current?.();
        setLearning(false);
        setPhase("choose");
        setNotice("Look & Listen didn't start. Screen sharing, or the notification, was declined.");
        return;
      }
      if (detail === "ready" && (openRef.current || learningRef.current)) {
        void waitForReady().then((obs) => {
          if (obs) void openReview(obs);
        });
      }
    };
    window.addEventListener("personal-agent-observe", onEvent);
    return () => window.removeEventListener("personal-agent-observe", onEvent);
  }, []);

  useEffect(() => {
    if (!open || !reviewKey) return;
    let cancel = false;
    void (async () => {
      const rows = await fetchObservations();
      const obs = rows.find((row) => row.sessionKey === reviewKey);
      if (!cancel && obs) await openReview(obs);
    })();
    return () => {
      cancel = true;
    };
  }, [open, reviewKey]);

  function elapsed(): number {
    return (Date.now() - startedAt.current) / 1000;
  }

  function pushCue(text: string) {
    const clean = text.trim();
    if (!clean) return;
    cues.current.push({ at: elapsed(), text: clean });
    setLive(cues.current.map((cue) => cue.text).join("\n"));
  }

  function addFrame(image: string) {
    if (framesRef.current.length >= 8) return;
    const frame = { at: elapsed(), image };
    framesRef.current = [...framesRef.current, frame];
    setFrames(framesRef.current);
  }

  async function fileToFrame(file: File) {
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      const jpeg = resizeToJpeg(image, image.naturalWidth, image.naturalHeight);
      if (jpeg) addFrame(jpeg);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function stopLearning() {
    if (nativeAgent() && mode === "screen") {
      nativeAgent()?.stopLookListen();
      const obs = await waitForReady();
      if (obs) {
        await openReview(obs);
        return;
      }
      setError("The phone's session didn't reach the server. You can still edit the draft.");
    }
    await finish();
  }

  async function begin(nextMode: "screen" | "narrate") {
    if (nextMode === "screen" && nativeAgent()) {
      beginNative();
      return;
    }
    setError("");
    setNotice("");
    cues.current = [];
    framesRef.current = [];
    setFrames([]);
    setLive("");
    startedAt.current = Date.now();
    setMode(nextMode);
    setLearning(true);
    setPhase("learning");

    let display: MediaStream | null = null;
    let mic: MediaStream | null = null;
    let video: HTMLVideoElement | null = null;
    let timer = 0;
    let recognizer: Recognizer | null = null;
    let stopped = false;
    let lastSig = -1;

    const halt = () => {
      if (stopped) return;
      stopped = true;
      window.clearInterval(timer);
      display?.getTracks().forEach((track) => track.stop());
      mic?.getTracks().forEach((track) => track.stop());
      if (video) video.srcObject = null;
      try {
        recognizer?.stop();
      } catch {
        /* already stopped */
      }
      stopRef.current = null;
      setLearning(false);
    };

    stopRef.current = halt;

    if (nextMode === "screen") {
      try {
        display = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 2 }, audio: false });
        video = document.createElement("video");
        video.srcObject = display;
        video.muted = true;
        await video.play();
        display.getVideoTracks()[0]?.addEventListener("ended", () => {
          halt();
          void finish();
        });
        timer = window.setInterval(() => {
          if (!video || video.videoWidth === 0) return;
          const jpeg = resizeToJpeg(video, video.videoWidth, video.videoHeight);
          if (!jpeg) return;
          const sample = jpeg.length % 997;
          if (lastSig >= 0 && Math.abs(sample - lastSig) < 8 && framesRef.current.length > 0) return;
          lastSig = sample;
          addFrame(jpeg);
        }, 4000);
      } catch {
        setNotice("Screen share didn't start. Narrate the task instead, and add screenshots if you want.");
        setMode("narrate");
      }
    }

    try {
      mic = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    } catch {
      setNotice((current) => current || "The microphone stayed off. You can still type what you're doing.");
    }

    const Ctor = speechCtor();
    if (Ctor) {
      recognizer = new Ctor();
      recognizer.lang = "en-US";
      recognizer.continuous = true;
      recognizer.interimResults = false;
      recognizer.onresult = (event) => {
        for (let index = event.resultIndex; index < event.results.length; index += 1) {
          const piece = event.results[index];
          if (piece?.isFinal) pushCue(piece[0].transcript);
        }
      };
      recognizer.onerror = () => {
        setNotice((current) => current || "Speech recognition stopped. Type the steps instead.");
      };
      recognizer.onend = () => {
        if (!stopped) {
          try {
            recognizer?.start();
          } catch {
            /* ignore restart races */
          }
        }
      };
      try {
        recognizer.start();
      } catch {
        setNotice((current) => current || "Speech recognition didn't start. Type the steps instead.");
      }
    } else {
      setNotice((current) => current || "This browser can't transcribe speech. Type what you're doing.");
    }
  }

  async function finish() {
    stopRef.current?.();
    const transcriptText = cues.current.map((cue) => cue.text).join(" ");
    setError("");
    try {
      const draft = await api.prepareLearnedTask({
        transcript: transcriptText,
        cues: cues.current,
        frames: framesRef.current,
      });
      setTitle(draft.title);
      setStepsText(draft.steps.join("\n"));
      setTranscript(draft.transcript);
      setFrames(draft.frames);
      setSource(draft.source);
    } catch (cause) {
      setTitle(cues.current[0]?.text.slice(0, 80) || "Learned task");
      setStepsText(cues.current.map((cue) => cue.text).join("\n"));
      setTranscript(transcriptText);
      setFrames(framesRef.current);
      setSource("narration");
      setError(cause instanceof Error ? cause.message : "The draft used your notes only.");
    }
    setPhase("review");
  }

  const save = useMutation({
    mutationFn: () =>
      api.saveLearnedTask({
        title,
        steps: stepsText.split("\n").map((line) => line.trim()).filter(Boolean),
        transcript,
        frames,
      }),
    onSuccess: () => {
      const key = reviewedKey.current;
      reviewedKey.current = null;
      if (key) void discardObservation(key);
      void queryClient.invalidateQueries({ queryKey: ["learned-tasks"] });
      void queryClient.invalidateQueries({ queryKey: ["training"] });
      void queryClient.invalidateQueries({ queryKey: ["bot"] });
      onClose();
      setPhase("choose");
    },
    onError: (cause) => setError(cause instanceof Error ? cause.message : "Couldn't save that task."),
  });

  function discard() {
    stopRef.current?.();
    const key = reviewedKey.current;
    reviewedKey.current = null;
    if (key) void discardObservation(key);
    cues.current = [];
    framesRef.current = [];
    setFrames([]);
    setPhase("choose");
    onClose();
  }

  if (!open && !learning) return null;

  return (
    <>
      {learning ? (
        <div className="fixed inset-x-0 top-0 z-[80] flex items-center justify-between gap-3 bg-[#9f1239] px-4 py-3 text-white" role="status">
          <span className="font-bold">Learning… {mode === "screen" ? "watching and listening" : "listening"}</span>
          <button type="button" onClick={() => void stopLearning()} className="rounded-full bg-white px-4 py-1.5 text-sm font-bold text-[#9f1239]">
            Stop
          </button>
        </div>
      ) : null}
      <div className="fixed inset-0 z-[70] flex items-end justify-center bg-[#16213a]/40 sm:items-center">
        <div className="max-h-[88vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-[var(--bg)] px-5 py-5 sm:rounded-3xl">
          {phase === "choose" ? (
            <>
              <h2 className="font-display text-2xl font-bold text-[var(--text)]">Look & Listen</h2>
              <p className="mt-1 text-sm text-[var(--dim)]">
                Nothing is recorded until you tap Start. Stop is always on screen while learning, and nothing is saved until you review it.
              </p>
              <p className="mt-3 rounded-2xl bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)]">
                {native
                  ? "This phone can watch the screen while you use other apps. Android asks you to share the screen, then a notification stays up with Pause and Stop. The microphone is optional. Nothing is saved until you review it."
                  : android
                    ? "This browser can't keep watching the screen in the background. Narrate the task and add screenshots, or use the Personal Agent app to watch while you use other apps."
                    : "On a phone, Android Chrome can't watch the screen in the background. Use Narrate the task and add screenshots. The Personal Agent app can watch while you use other apps."}
              </p>
              <div className="mt-4 space-y-2">
                {native || screenOk ? (
                  <button type="button" onClick={() => void begin("screen")} className="w-full rounded-2xl bg-[#16213a] px-4 py-3 text-left text-sm font-bold text-white">
                    Watch and listen
                    <span className="mt-1 block font-normal text-white/70">
                      {native
                        ? "A notification stays up while you use other apps. Stop is on that notification."
                        : "Desktop Chrome and Edge can share a screen. Android may refuse."}
                    </span>
                  </button>
                ) : (
                  <p className="rounded-2xl bg-[var(--surface)] px-3 py-2 text-sm text-[var(--dim)]">
                    This browser can't share the screen. Narrate the task instead.
                  </p>
                )}
                <button type="button" onClick={() => void begin("narrate")} className="w-full rounded-2xl bg-[var(--accent)] px-4 py-3 text-left text-sm font-bold text-[var(--accent-ink)]">
                  Narrate the task
                  <span className="mt-1 block font-normal">No camera and no screen share. Speak or type, and add screenshots yourself.</span>
                </button>
              </div>
              <button type="button" onClick={onClose} className="mt-4 text-sm font-semibold text-[var(--dim)]">Not now</button>
            </>
          ) : null}
          {phase === "learning" ? (
            <div className="pt-12">
              <h2 className="font-display text-2xl font-bold text-[var(--text)]">Learning this task</h2>
              {native && mode === "screen" ? (
                <p className="mt-2 text-sm text-[var(--text)]">
                  You can switch to other apps. The notification keeps Pause and Stop. Come back here before anything is saved.
                </p>
              ) : null}
              <p className="mt-2 whitespace-pre-wrap text-sm text-[var(--dim)]">{live || "Say what you're doing. Each line becomes a step."}</p>
              <p className="mt-2 text-xs text-[var(--dim)]">{frames.length} frame{frames.length === 1 ? "" : "s"}</p>
              {notice ? <p className="mt-2 text-sm text-[var(--text)]">{notice}</p> : null}
              <form
                className="mt-3 flex gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  pushCue(typed);
                  setTyped("");
                }}
              >
                <input value={typed} onChange={(event) => setTyped(event.target.value)} placeholder="Or type this step" aria-label="Type a step" className="min-w-0 flex-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm" />
                <button type="submit" className="rounded-full bg-[var(--surface)] px-3 text-sm font-bold ring-1 ring-[var(--border)]">Add</button>
              </form>
              <label className="mt-3 block text-sm font-semibold text-[var(--text)]">
                Add a screenshot
                <input
                  type="file"
                  accept="image/*"
                  className="mt-1 block w-full text-sm"
                  onChange={(event: ChangeEvent<HTMLInputElement>) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) void fileToFrame(file);
                  }}
                />
              </label>
            </div>
          ) : null}
          {phase === "review" ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                save.mutate();
              }}
            >
              <h2 className="font-display text-2xl font-bold text-[var(--text)]">Review before saving</h2>
              <p className="mt-1 text-sm text-[var(--dim)]">
                {source === "vision" ? "Steps came from the vision model." : "Steps came from what you said and the frames."} Nothing is in training until you save.
              </p>
              {error ? <p className="mt-2 text-sm text-[var(--coral)]">{error}</p> : null}
              <label className="mt-3 block text-sm font-semibold" htmlFor="learn-title">Title</label>
              <input id="learn-title" value={title} onChange={(event) => setTitle(event.target.value)} className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm" />
              <label className="mt-3 block text-sm font-semibold" htmlFor="learn-steps">Steps, one per line</label>
              <textarea id="learn-steps" value={stepsText} onChange={(event) => setStepsText(event.target.value)} rows={6} className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm" />
              <label className="mt-3 block text-sm font-semibold" htmlFor="learn-said">Narration</label>
              <textarea id="learn-said" value={transcript} onChange={(event) => setTranscript(event.target.value)} rows={3} className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm" />
              {frames.length > 0 ? (
                <div className="mt-3 flex gap-2 overflow-x-auto">
                  {frames.map((frame) => (
                    <img key={`${frame.at}-${frame.image.slice(-12)}`} src={frame.image} alt="" className="h-20 w-28 shrink-0 rounded-lg object-cover" />
                  ))}
                </div>
              ) : null}
              <div className="mt-4 flex gap-2">
                <button type="submit" disabled={save.isPending} className="flex-1 rounded-full bg-[var(--accent)] py-2.5 text-sm font-bold text-[var(--accent-ink)]">
                  {save.isPending ? "Saving…" : "Save to training"}
                </button>
                <button type="button" onClick={discard} className="rounded-full px-4 py-2.5 text-sm font-semibold text-[var(--coral)]">
                  Delete
                </button>
              </div>
            </form>
          ) : null}
        </div>
      </div>
    </>
  );
}
