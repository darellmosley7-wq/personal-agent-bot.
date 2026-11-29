import { z } from "zod";

const MAX_FRAMES = 8;
const MAX_IMAGE = 120_000;

export const frameShape = z.object({
  at: z.number().min(0).max(60 * 60 * 4),
  image: z.string().max(MAX_IMAGE),
});

export const cueShape = z.object({
  at: z.number().min(0).max(60 * 60 * 4),
  text: z.string().trim().min(1).max(500),
});

export type Frame = z.infer<typeof frameShape>;
export type Cue = z.infer<typeof cueShape>;

export function taskNote(title: string, steps: string[], transcript: string): string {
  const lines = [`Learned task: ${title}`, "How to do it:", ...steps.map((step, index) => `${index + 1}. ${step}`)];
  const said = transcript.trim();
  if (said) lines.push(`What was said: ${said.slice(0, 2000)}`);
  return lines.join("\n");
}

function stamp(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}

export function stepsFromNarration(cues: Cue[], transcript: string): string[] {
  const bits = cues.length > 0
    ? cues
    : transcript
        .split(/(?<=[.!?])\s+|\n+/)
        .map((text) => text.trim())
        .filter((text) => text.length > 0)
        .map((text, index) => ({ at: index * 5, text }));
  const steps = bits
    .map((cue) => `${stamp(cue.at)} — ${cue.text.replace(/\s+/g, " ").trim()}`)
    .filter((step) => step.length > 8);
  return steps.slice(0, 20);
}

export function titleFromNarration(cues: Cue[], transcript: string): string {
  const raw = (cues[0]?.text ?? transcript).replace(/\s+/g, " ").trim();
  const cut = raw.split(/[.!?]/)[0]?.trim() || "Learned task";
  return cut.slice(0, 80);
}

function llmOn(): boolean {
  return /^(1|true|yes|on)$/i.test(process.env.LLM_ENABLED ?? "") && Boolean(process.env.LLM_API_KEY);
}

function keepFrames(frames: Frame[]): Frame[] {
  return frames.filter((frame) => /^data:image\/(?:jpeg|png);base64,[a-z0-9+/=\s]+$/i.test(frame.image)).slice(0, MAX_FRAMES);
}

async function stepsFromVision(transcript: string, frames: Frame[]): Promise<{ title: string; steps: string[] } | null> {
  if (!llmOn() || frames.length === 0) return null;
  const key = process.env.LLM_API_KEY ?? "";
  const model = process.env.LLM_MODEL?.trim() || "gpt-4o-mini";
  const base = (process.env.LLM_BASE_URL?.trim() || "https://api.openai.com/v1").replace(/\/$/, "");
  try {
    const url = new URL(base);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    const response = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        messages: [
          {
            role: "system",
            content:
              "You turn a screen recording and its narration into a task the owner can repeat. Reply with one JSON object {\"title\": string, \"steps\": string[]} and nothing else. Use only what the words and pictures show. Do not invent apps, clicks, or passwords.",
          },
          {
            role: "user",
            content: [
              { type: "text", text: transcript.slice(0, 6000) || "No narration." },
              ...frames.slice(0, 4).map((frame) => ({
                type: "image_url",
                image_url: { url: frame.image },
              })),
            ],
          },
        ],
      }),
      signal: AbortSignal.timeout(25_000),
    });
    if (!response.ok) return null;
    const payload = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const text = (payload.choices?.[0]?.message?.content ?? "").replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    const parsed = JSON.parse(text) as { title?: unknown; steps?: unknown };
    if (typeof parsed.title !== "string" || !Array.isArray(parsed.steps)) return null;
    const steps = parsed.steps.filter((step): step is string => typeof step === "string" && step.trim().length > 0).slice(0, 20);
    if (steps.length === 0) return null;
    return { title: parsed.title.trim().slice(0, 80) || "Learned task", steps };
  } catch (error) {
    console.error(`Vision draft failed (${error instanceof Error ? error.name : "Error"})`);
    return null;
  }
}

export async function draftLearnedTask(input: { transcript: string; cues: Cue[]; frames: Frame[] }): Promise<{
  title: string;
  steps: string[];
  transcript: string;
  frames: Frame[];
  source: "narration" | "vision";
}> {
  const frames = keepFrames(input.frames);
  const transcript = input.transcript.trim().slice(0, 20_000);
  const vision = await stepsFromVision(transcript, frames);
  if (vision) {
    return { title: vision.title, steps: vision.steps, transcript, frames, source: "vision" };
  }
  const steps = stepsFromNarration(input.cues, transcript);
  return {
    title: titleFromNarration(input.cues, transcript),
    steps: steps.length > 0 ? steps : ["No steps were captured. Add them before saving."],
    transcript,
    frames,
    source: "narration",
  };
}
