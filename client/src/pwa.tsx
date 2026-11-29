import { useEffect, useState } from "react";

type InstallPrompt = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

function standalone(): boolean {
  return window.matchMedia("(display-mode: standalone)").matches;
}

export function InstallAppButton({ prominent = false }: { prominent?: boolean }) {
  const [prompt, setPrompt] = useState<InstallPrompt | null>(null);
  const [installed, setInstalled] = useState(false);
  const [hint, setHint] = useState("");

  useEffect(() => {
    if (standalone()) setInstalled(true);
    const onPrompt = (event: Event) => {
      event.preventDefault();
      setPrompt(event as InstallPrompt);
    };
    const onInstalled = () => {
      setInstalled(true);
      setPrompt(null);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  const host = window as Window & { PersonalAgent?: { startLookListen?: () => void } };
  if (typeof host.PersonalAgent?.startLookListen === "function" || installed) return null;

  async function install() {
    if (!prompt) {
      setHint("In Chrome, open the menu and choose Add to Home screen.");
      return;
    }
    await prompt.prompt();
    const choice = await prompt.userChoice;
    if (choice.outcome === "accepted") setInstalled(true);
    setPrompt(null);
  }

  return (
    <div className={prominent ? "px-4 pt-3" : ""}>
      <button
        type="button"
        onClick={() => void install()}
        className={
          prominent
            ? "w-full rounded-full bg-[var(--accent)] py-2.5 text-[15px] font-bold text-[var(--accent-ink)]"
            : "rounded-full bg-[var(--accent)] px-3 py-1.5 text-xs font-bold text-[var(--accent-ink)]"
        }
      >
        Install app
      </button>
      {hint ? <p className="mt-2 text-center text-xs text-[var(--dim)]">{hint}</p> : null}
    </div>
  );
}
