import path from "node:path";
import { passcodeMatches } from "./auth";
import type { BotDb } from "./db";
import { finishPhoneAction, phoneStatus, pollPhone, resumePhone, stopPhone } from "./phone";
import {
  createSchedule,
  deleteSchedule,
  listNotifications,
  listSchedules,
  pauseSchedule,
  resumeSchedule,
  tickSchedules,
  type ScheduleKind,
  type ScheduleRunner,
} from "./schedules";

type Json = (body: unknown, status?: number) => Response;

function cronAuthorized(request: Request): boolean {
  const secret = (process.env.CRON_SECRET ?? "").trim();
  if (!secret) return false;
  const header = request.headers.get("x-cron-secret") ?? "";
  const authorization = request.headers.get("authorization") ?? "";
  const bearer = /^bearer\s+/i.test(authorization) ? authorization.replace(/^bearer\s+/i, "").trim() : "";
  if (header && passcodeMatches(header, secret)) return true;
  return bearer.length > 0 && passcodeMatches(bearer, secret);
}

async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  return {};
}

export async function handleAppRoutes(options: {
  request: Request;
  url: URL;
  authed: boolean;
  locked: boolean;
  db: BotDb;
  dataDir: string;
  runSchedule: ScheduleRunner;
  json: Json;
  withSecurity: (response: Response) => Response;
}): Promise<Response | null> {
  const { request, url, json } = options;
  const pathName = url.pathname;
  if (!pathName.startsWith("/api/")) return null;

  if (pathName.startsWith("/api/media/screenshots/")) {
    if (options.locked && !options.authed) return json({ error: "Passcode required." }, 401);
    if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "Use GET." }, 405);
    const name = pathName.split("/").pop() ?? "";
    if (!/^[a-f0-9]{16}\.png$/.test(name)) return json({ error: "Not found." }, 404);
    const file = Bun.file(path.join(options.dataDir, "screenshots", name));
    if (!(await file.exists())) return json({ error: "Not found." }, 404);
    const headers = new Headers({ "content-type": "image/png", "cache-control": "private, max-age=86400" });
    return options.withSecurity(new Response(request.method === "HEAD" ? null : file, { headers }));
  }

  const userOk = !options.locked || options.authed;
  if (pathName === "/api/schedules/tick" && (request.method === "POST" || request.method === "GET")) {
    if (!userOk && !cronAuthorized(request)) return json({ error: "Passcode required." }, 401);
    const result = await tickSchedules(options.db, options.runSchedule);
    return json(result);
  }
  if (!userOk) return json({ error: "Passcode required." }, 401);

  try {
    if (pathName === "/api/schedules" && request.method === "GET") {
      return json({ schedules: await listSchedules(options.db) });
    }
    if (pathName === "/api/schedules" && request.method === "POST") {
      const body = asRecord(await readJson(request));
      const kind = String(body.kind ?? "") as ScheduleKind;
      const created = await createSchedule(options.db, {
        title: String(body.title ?? ""),
        prompt: String(body.prompt ?? ""),
        kind,
        runAt: typeof body.runAt === "string" || typeof body.runAt === "number" ? body.runAt : null,
        intervalMinutes: typeof body.intervalMinutes === "number" ? body.intervalMinutes : Number(body.intervalMinutes ?? 0) || null,
        intervalHours: typeof body.intervalHours === "number" ? body.intervalHours : Number(body.intervalHours ?? 0) || null,
        dailyTime: typeof body.dailyTime === "string" ? body.dailyTime : null,
        timezone: typeof body.timezone === "string" ? body.timezone : null,
      });
      return json({ schedule: created });
    }
    const scheduleMatch = /^\/api\/schedules\/(\d+)(?:\/(pause|resume))?$/.exec(pathName);
    if (scheduleMatch) {
      const id = Number(scheduleMatch[1]);
      const action = scheduleMatch[2];
      if (request.method === "DELETE" && !action) return json(await deleteSchedule(options.db, id));
      if (request.method === "POST" && action === "pause") return json({ schedule: await pauseSchedule(options.db, id) });
      if (request.method === "POST" && action === "resume") return json({ schedule: await resumeSchedule(options.db, id) });
    }
    if (pathName === "/api/notifications" && request.method === "GET") {
      const after = Number(url.searchParams.get("after") ?? "0");
      const cursor = Number.isFinite(after) && after > 0 ? after : 0;
      return json({ notifications: await listNotifications(options.db, cursor) });
    }
    if (pathName === "/api/phone/poll" && request.method === "GET") return json(await pollPhone(options.db));
    if (pathName === "/api/phone/status" && request.method === "GET") return json(await phoneStatus(options.db));
    if (pathName === "/api/phone/stop" && request.method === "POST") return json(await stopPhone(options.db));
    if (pathName === "/api/phone/resume" && request.method === "POST") return json(await resumePhone(options.db));
    if (pathName === "/api/phone/result" && request.method === "POST") {
      const body = asRecord(await readJson(request));
      const id = Number(body.id);
      if (!Number.isInteger(id) || id < 1) return json({ error: "That phone action isn't valid." }, 400);
      return json(
        await finishPhoneAction(options.db, {
          id,
          ok: body.ok === true,
          cancelled: body.cancelled === true,
          error: typeof body.error === "string" ? body.error : "",
          screen: body.screen,
        }),
      );
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "That didn't work.";
    const status = /no longer exists|not found/i.test(message) ? 404 : 400;
    return json({ error: message }, status);
  }
  return null;
}
