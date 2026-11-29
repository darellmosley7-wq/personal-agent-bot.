import { eq } from "drizzle-orm";
import { z } from "zod";
import type { openDatabase } from "./db";
import type { Cue, Frame } from "./learned";
import * as schema from "./schema";

type Database = ReturnType<typeof openDatabase>["db"];

const MAX_FRAMES = 8;
const MAX_CUES = 80;
const MAX_AT = 60 * 60 * 4;
const IMAGE = /^data:image\/(?:jpeg|png);base64,[a-z0-9+/=\s]+$/i;

const bodyShape = z.object({
  sessionKey: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9-]{8,80}$/, "Session key should be 8–80 letters, numbers, or dashes."),
  status: z.enum(["open", "ready"]).default("open"),
  frames: z
    .array(
      z.object({
        at: z.number().min(0).max(60 * 60 * 24),
        image: z.string().max(120_000),
      }),
    )
    .max(4)
    .default([]),
  cues: z
    .array(
      z.object({
        at: z.number().min(0).max(60 * 60 * 24),
        text: z.string().trim().min(1).max(500),
      }),
    )
    .max(20)
    .default([]),
});

const keyShape = z.object({
  sessionKey: z.string().trim().regex(/^[A-Za-z0-9-]{8,80}$/, "Session key should be 8–80 letters, numbers, or dashes."),
});

export class ObserveError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ObserveError";
    this.status = status;
  }
}

export type ObservationView = {
  sessionKey: string;
  status: "open" | "ready";
  transcript: string;
  cues: Cue[];
  frames: Frame[];
  createdAt: string;
  updatedAt: string;
};

let tail: Promise<void> = Promise.resolve();

function enqueue<T>(work: () => Promise<T>): Promise<T> {
  const run = tail.then(work, work);
  tail = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function clampAt(at: number): number {
  if (!Number.isFinite(at) || at < 0) return 0;
  return Math.min(at, MAX_AT);
}

function readJson<T>(raw: string, map: (value: unknown) => T | null): T[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item) => {
      const mapped = map(item);
      return mapped ? [mapped] : [];
    });
  } catch {
    return [];
  }
}

function readCues(raw: string): Cue[] {
  return readJson(raw, (item) => {
    if (!item || typeof item !== "object") return null;
    const cue = item as { at?: unknown; text?: unknown };
    if (typeof cue.at !== "number" || typeof cue.text !== "string" || cue.text.trim().length === 0) return null;
    return { at: clampAt(cue.at), text: cue.text.trim().slice(0, 500) };
  });
}

function readFrames(raw: string): Frame[] {
  return readJson(raw, (item) => {
    if (!item || typeof item !== "object") return null;
    const frame = item as { at?: unknown; image?: unknown };
    if (typeof frame.at !== "number" || typeof frame.image !== "string" || !IMAGE.test(frame.image)) return null;
    return { at: clampAt(frame.at), image: frame.image };
  });
}

function thinFrames(frames: Frame[]): Frame[] {
  const sorted = [...frames].sort((a, b) => a.at - b.at);
  if (sorted.length <= MAX_FRAMES) return sorted;
  const last = sorted.length - 1;
  const picked: Frame[] = [];
  const seen = new Set<number>();
  for (let index = 0; index < MAX_FRAMES; index += 1) {
    const choice = Math.round((index * last) / (MAX_FRAMES - 1));
    if (seen.has(choice)) continue;
    seen.add(choice);
    const frame = sorted[choice];
    if (frame) picked.push(frame);
  }
  return picked;
}

function mergeCues(existing: Cue[], incoming: Cue[]): Cue[] {
  const merged = [...existing];
  for (const cue of incoming) {
    const text = cue.text.trim();
    if (!text) continue;
    const last = merged[merged.length - 1];
    if (last && last.text === text) continue;
    merged.push({ at: clampAt(cue.at), text: text.slice(0, 500) });
  }
  return merged.slice(-MAX_CUES);
}

function toView(row: typeof schema.observations.$inferSelect): ObservationView {
  const cues = readCues(row.cues);
  return {
    sessionKey: row.sessionKey,
    status: row.status,
    transcript: row.transcript,
    cues,
    frames: readFrames(row.frames),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function applyObservation(db: Database, body: unknown): Promise<ObservationView> {
  const parsed = bodyShape.safeParse(body ?? {});
  if (!parsed.success) {
    throw new ObserveError(400, parsed.error.issues[0]?.message ?? "Check that observation.");
  }
  const input = parsed.data;
  const incomingFrames = thinFrames(
    input.frames
      .filter((frame) => IMAGE.test(frame.image))
      .map((frame) => ({ at: clampAt(frame.at), image: frame.image })),
  );
  const incomingCues = input.cues.map((cue) => ({ at: clampAt(cue.at), text: cue.text.trim() }));

  return enqueue(async () => {
    const existingRows = await db
      .select()
      .from(schema.observations)
      .where(eq(schema.observations.sessionKey, input.sessionKey))
      .limit(1);
    const existing = existingRows[0];
    if (existing?.status === "ready" && input.status === "open") {
      throw new ObserveError(409, "That Look & Listen session is already waiting for review.");
    }
    if (existing?.status === "ready") return toView(existing);

    const cues = mergeCues(existing ? readCues(existing.cues) : [], incomingCues);
    const frames = thinFrames([...(existing ? readFrames(existing.frames) : []), ...incomingFrames]);
    const transcript = cues.map((cue) => cue.text).join(" ").slice(0, 20_000);
    const now = new Date();

    if (!existing) {
      await db
        .update(schema.observations)
        .set({ status: "ready", updatedAt: now })
        .where(eq(schema.observations.status, "open"));
      await db.insert(schema.observations).values({
        sessionKey: input.sessionKey,
        status: input.status,
        transcript,
        cues: JSON.stringify(cues),
        frames: JSON.stringify(frames),
        createdAt: now,
        updatedAt: now,
      });
    } else {
      await db
        .update(schema.observations)
        .set({
          status: input.status,
          transcript,
          cues: JSON.stringify(cues),
          frames: JSON.stringify(frames),
          updatedAt: now,
        })
        .where(eq(schema.observations.sessionKey, input.sessionKey));
    }

    const saved = await db
      .select()
      .from(schema.observations)
      .where(eq(schema.observations.sessionKey, input.sessionKey))
      .limit(1);
    const row = saved[0];
    if (!row) throw new ObserveError(500, "That observation couldn't be saved.");
    return toView(row);
  });
}

export async function listObservations(db: Database): Promise<ObservationView[]> {
  const rows = await db.select().from(schema.observations);
  return rows
    .filter((row) => row.status === "open" || row.status === "ready")
    .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
    .slice(0, 5)
    .map(toView);
}

export async function deleteObservation(db: Database, body: unknown): Promise<{ ok: true }> {
  const parsed = keyShape.safeParse(body ?? {});
  if (!parsed.success) {
    throw new ObserveError(400, parsed.error.issues[0]?.message ?? "Send the session key.");
  }
  const existing = await db
    .select({ id: schema.observations.id })
    .from(schema.observations)
    .where(eq(schema.observations.sessionKey, parsed.data.sessionKey))
    .limit(1);
  if (!existing[0]) throw new ObserveError(404, "That session is already gone.");
  await db.delete(schema.observations).where(eq(schema.observations.sessionKey, parsed.data.sessionKey));
  return { ok: true };
}
