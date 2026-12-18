import { and, asc, eq, lte } from "drizzle-orm";
import type { BotDb } from "./db";
import * as schema from "./schema";

export type ScheduleKind = "once" | "interval" | "daily";

export type ScheduleInput = {
  title: string;
  prompt: string;
  kind: ScheduleKind;
  runAt?: string | number | null;
  intervalMinutes?: number | null;
  intervalHours?: number | null;
  dailyTime?: string | null;
  timezone?: string | null;
};

export type ScheduleView = {
  id: number;
  title: string;
  prompt: string;
  status: string;
  kind: string;
  runAt: string | null;
  intervalMinutes: number | null;
  dailyTime: string | null;
  timezone: string;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastOutput: string | null;
};

type ScheduleRow = typeof schema.schedules.$inferSelect;

export type ScheduleRunner = (db: BotDb, row: ScheduleRow) => Promise<string>;

export function defaultTimezone(): string {
  return safeZone(process.env.TZ_DEFAULT || "America/New_York");
}

export function safeZone(input: string | null | undefined): string {
  const zone = (input ?? "").trim() || "America/New_York";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone }).format(new Date());
    return zone;
  } catch {
    return "America/New_York";
  }
}

function zoneParts(date: Date, timeZone: string): { year: number; month: number; day: number; hour: number; minute: number } {
  const map: Record<string, string> = {};
  for (const part of new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(date)) {
    if (part.type !== "literal") map[part.type] = part.value;
  }
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour === "24" ? "0" : map.hour),
    minute: Number(map.minute),
  };
}

function zonedTimeToUtc(year: number, month: number, day: number, hour: number, minute: number, timeZone: string): Date {
  const utcGuess = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  const seen = zoneParts(new Date(utcGuess), timeZone);
  const seenUtc = Date.UTC(seen.year, seen.month - 1, seen.day, seen.hour, seen.minute, 0, 0);
  const corrected = new Date(utcGuess - (seenUtc - utcGuess));
  const check = zoneParts(corrected, timeZone);
  if (check.hour !== hour || check.minute !== minute || check.day !== day) {
    const again = Date.UTC(check.year, check.month - 1, check.day, check.hour, check.minute, 0, 0);
    return new Date(corrected.getTime() - (again - Date.UTC(year, month - 1, day, hour, minute, 0, 0)));
  }
  return corrected;
}

export function nextDailyRun(dailyTime: string, timeZone: string, from: Date): Date {
  const match = /^(\d{1,2}):(\d{2})$/.exec(dailyTime.trim());
  if (!match) throw new Error("Use a time like 08:30.");
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) throw new Error("Use a time like 08:30.");
  const zone = safeZone(timeZone);
  const today = zoneParts(from, zone);
  const candidate = zonedTimeToUtc(today.year, today.month, today.day, hour, minute, zone);
  if (candidate.getTime() > from.getTime() + 15_000) return candidate;
  const tomorrow = zonedTimeToUtc(today.year, today.month, today.day + 1, hour, minute, zone);
  return tomorrow;
}

function intervalMinutes(input: ScheduleInput): number {
  const hours = Number(input.intervalHours ?? 0);
  const minutes = Number(input.intervalMinutes ?? 0);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) throw new Error("Give a number of minutes or hours.");
  const total = Math.round(hours * 60 + minutes);
  if (total < 1 || total > 10_080) throw new Error("Use an interval between 1 minute and 7 days.");
  return total;
}

export function initialNextRun(input: ScheduleInput, now = new Date()): { next: Date; runAt: Date | null; minutes: number | null; dailyTime: string | null; timezone: string } {
  const timezone = safeZone(input.timezone ?? defaultTimezone());
  if (input.kind === "once") {
    const runAt = new Date(input.runAt ?? "");
    if (Number.isNaN(runAt.getTime())) throw new Error("Give a date and time for the reminder.");
    if (runAt.getTime() < now.getTime() - 60_000) throw new Error("That time already passed.");
    return { next: runAt, runAt, minutes: null, dailyTime: null, timezone };
  }
  if (input.kind === "interval") {
    const minutes = intervalMinutes(input);
    return { next: new Date(now.getTime() + minutes * 60_000), runAt: null, minutes, dailyTime: null, timezone };
  }
  if (input.kind === "daily") {
    const dailyTime = (input.dailyTime ?? "").trim();
    const next = nextDailyRun(dailyTime, timezone, now);
    const match = /^(\d{1,2}):(\d{2})$/.exec(dailyTime);
    const normalized = match ? `${String(Number(match[1])).padStart(2, "0")}:${match[2]}` : dailyTime;
    return { next, runAt: null, minutes: null, dailyTime: normalized, timezone };
  }
  throw new Error("Choose a one-time reminder, an interval, or a daily time.");
}

function view(row: ScheduleRow): ScheduleView {
  return {
    id: row.id,
    title: row.title,
    prompt: row.prompt,
    status: row.status,
    kind: row.kind,
    runAt: row.runAt ? row.runAt.toISOString() : null,
    intervalMinutes: row.intervalMinutes,
    dailyTime: row.dailyTime,
    timezone: row.timezone,
    nextRunAt: row.nextRunAt ? row.nextRunAt.toISOString() : null,
    lastRunAt: row.lastRunAt ? row.lastRunAt.toISOString() : null,
    lastOutput: row.lastOutput,
  };
}

export async function listSchedules(db: BotDb): Promise<ScheduleView[]> {
  const rows = await db.select().from(schema.schedules).orderBy(asc(schema.schedules.nextRunAt));
  return rows.map(view);
}

export async function createSchedule(db: BotDb, input: ScheduleInput, now = new Date()): Promise<ScheduleView> {
  const title = input.title.trim().slice(0, 80);
  const prompt = input.prompt.trim().slice(0, 2000);
  if (!title) throw new Error("Give the schedule a name.");
  if (!prompt) throw new Error("Write what the bot should do.");
  const plan = initialNextRun(input, now);
  const inserted = await db
    .insert(schema.schedules)
    .values({
      title,
      prompt,
      status: "active",
      kind: input.kind,
      runAt: plan.runAt,
      intervalMinutes: plan.minutes,
      dailyTime: plan.dailyTime,
      timezone: plan.timezone,
      nextRunAt: plan.next,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  const row = inserted[0];
  if (!row) throw new Error("Could not save that schedule.");
  return view(row);
}

export async function pauseSchedule(db: BotDb, id: number): Promise<ScheduleView> {
  const rows = await db.select().from(schema.schedules).where(eq(schema.schedules.id, id)).limit(1);
  const row = rows[0];
  if (!row) throw new Error("That schedule no longer exists.");
  if (row.status === "done") throw new Error("That reminder already ran.");
  await db.update(schema.schedules).set({ status: "paused", updatedAt: new Date() }).where(eq(schema.schedules.id, id));
  return view({ ...row, status: "paused" });
}

export async function resumeSchedule(db: BotDb, id: number, now = new Date()): Promise<ScheduleView> {
  const rows = await db.select().from(schema.schedules).where(eq(schema.schedules.id, id)).limit(1);
  const row = rows[0];
  if (!row) throw new Error("That schedule no longer exists.");
  if (row.kind === "once" && row.runAt && row.runAt.getTime() < now.getTime() - 60_000 && row.status !== "active") {
    throw new Error("That reminder already passed. Create a new one.");
  }
  let next = row.nextRunAt ?? now;
  if (row.kind === "interval" && row.intervalMinutes) next = new Date(now.getTime() + row.intervalMinutes * 60_000);
  if (row.kind === "daily" && row.dailyTime) next = nextDailyRun(row.dailyTime, row.timezone, now);
  if (row.kind === "once" && row.runAt) next = row.runAt;
  await db.update(schema.schedules).set({ status: "active", nextRunAt: next, updatedAt: now }).where(eq(schema.schedules.id, id));
  return view({ ...row, status: "active", nextRunAt: next });
}

export async function deleteSchedule(db: BotDb, id: number): Promise<{ ok: true }> {
  const rows = await db.select().from(schema.schedules).where(eq(schema.schedules.id, id)).limit(1);
  if (!rows[0]) throw new Error("That schedule no longer exists.");
  await db.delete(schema.schedules).where(eq(schema.schedules.id, id));
  return { ok: true };
}

function following(row: ScheduleRow, now: Date): { status: "active" | "done"; next: Date | null } {
  if (row.kind === "once") return { status: "done", next: null };
  if (row.kind === "interval" && row.intervalMinutes) {
    return { status: "active", next: new Date(now.getTime() + row.intervalMinutes * 60_000) };
  }
  if (row.kind === "daily" && row.dailyTime) {
    return { status: "active", next: nextDailyRun(row.dailyTime, row.timezone, now) };
  }
  return { status: "done", next: null };
}

const ticking = new WeakSet<BotDb>();

export async function tickSchedules(db: BotDb, run: ScheduleRunner, now = new Date()): Promise<{ ran: number }> {
  if (ticking.has(db)) return { ran: 0 };
  ticking.add(db);
  let ran = 0;
  try {
    const due = await db
      .select()
      .from(schema.schedules)
      .where(and(eq(schema.schedules.status, "active"), lte(schema.schedules.nextRunAt, now)))
      .orderBy(asc(schema.schedules.id))
      .limit(5);
    for (const row of due) {
      const claimed = await db
        .update(schema.schedules)
        .set({ status: "running", nextRunAt: new Date(now.getTime() + 2 * 60_000), updatedAt: now })
        .where(and(eq(schema.schedules.id, row.id), eq(schema.schedules.status, "active")))
        .returning({ id: schema.schedules.id });
      if (!claimed[0]) continue;
      let output = "";
      try {
        output = (await run(db, row)).trim().slice(0, 8000);
      } catch (error) {
        output = error instanceof Error ? error.message : "That scheduled task failed.";
        console.error(`Schedule ${row.id} failed (${error instanceof Error ? error.name : "Error"})`);
      }
      if (!output) output = "Done.";
      const next = following(row, new Date());
      await db
        .update(schema.schedules)
        .set({
          status: next.status,
          nextRunAt: next.next,
          lastRunAt: new Date(),
          lastOutput: output.slice(0, 4000),
          updatedAt: new Date(),
        })
        .where(eq(schema.schedules.id, row.id));
      await db.insert(schema.notifications).values({
        scheduleId: row.id,
        title: row.title,
        body: output.slice(0, 500),
        createdAt: new Date(),
      });
      ran += 1;
    }
  } finally {
    ticking.delete(db);
  }
  return { ran };
}

export function startScheduler(db: BotDb, run: ScheduleRunner, intervalMs = 30_000): () => void {
  const timer = setInterval(() => {
    void tickSchedules(db, run).catch((error) => {
      console.error(`Scheduler tick failed (${error instanceof Error ? error.name : "Error"})`);
    });
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

export async function listNotifications(db: BotDb, after: number) {
  const rows = await db.select().from(schema.notifications).orderBy(asc(schema.notifications.id));
  return rows
    .filter((row) => row.id > after)
    .slice(0, 20)
    .map((row) => ({
      id: row.id,
      scheduleId: row.scheduleId,
      title: row.title,
      body: row.body,
      createdAt: row.createdAt.toISOString(),
    }));
}
