import path from "node:path";
import { z } from "zod";
import { executePrivileged, type Ctx } from "@hatch/space-sdk";
import { Actions } from "./actions";
import {
  clearSessionCookie,
  createLoginLimiter,
  issueSession,
  normalizePasscode,
  passcodeMatches,
  readSessionCookie,
  requestIsSecure,
  sessionCookie,
  sessionValid,
} from "./auth";
import { shutdownBrowser, browserEnabled } from "./browser";
import { openDatabase } from "./db";
import { complete } from "./inference";
import { ObserveError, applyObservation, deleteObservation, listObservations } from "./observe";
import { handleAppRoutes } from "./routes";
import { setDataDir } from "./runtime";
import { runScheduledJob } from "./schedule-run";
import { startScheduler } from "./schedules";
import "./privileged";

type ActionDef = {
  request: z.ZodType;
  response: z.ZodType;
  handler: (ctx: Ctx, args: never) => unknown;
};

const securityHeaders: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "content-security-policy": [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob:",
    "connect-src 'self'",
    "media-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; "),
};

function json(body: unknown, status = 200): Response {
  const headers = new Headers(securityHeaders);
  headers.set("content-type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(body), { status, headers });
}

function withSecurity(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(securityHeaders)) headers.set(key, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function safeFile(rootDir: string, pathname: string): string | null {
  const root = path.resolve(rootDir);
  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  const target = path.resolve(root, `.${decoded}`);
  if (target !== root && !target.startsWith(`${root}${path.sep}`)) return null;
  return target;
}

async function serveClient(clientDir: string | null, pathname: string): Promise<Response> {
  if (!clientDir) {
    return new Response("Build the client first: bun run build", {
      status: 503,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
  const indexPath = safeFile(clientDir, "/index.html");
  const requested = pathname === "/" ? indexPath : safeFile(clientDir, pathname);
  if (!requested) return new Response("Not found", { status: 404 });
  const file = Bun.file(requested);
  if (await file.exists()) return withSecurity(new Response(file));
  const last = pathname.split("/").pop() ?? "";
  if (!last.includes(".") && indexPath && (await Bun.file(indexPath).exists())) {
    return withSecurity(new Response(Bun.file(indexPath)));
  }
  return new Response("Not found", { status: 404 });
}

function makeCtx(db: ReturnType<typeof openDatabase>["db"]): Ctx {
  return {
    db: () => db as never,
    invalidateQueries() {},
    inference: { complete },
    executePrivileged,
  };
}

function clientAddress(server: { requestIP: (request: Request) => { address: string } | null }, request: Request): string {
  return server.requestIP(request)?.address ?? "unknown";
}

export function createServer(options: {
  dataDir: string;
  port?: number;
  clientDir?: string | null;
  passcode?: string;
}) {
  const handle = openDatabase(options.dataDir);
  setDataDir(handle.db, options.dataDir);
  const ctx = makeCtx(handle.db);
  const clientDir = options.clientDir === undefined ? null : options.clientDir;
  const secret = normalizePasscode(options.passcode ?? process.env.APP_PASSCODE);
  const limiter = createLoginLimiter();
  const actions = Actions as unknown as Record<string, ActionDef>;
  const runSchedule = (db: typeof handle.db, row: Parameters<typeof runScheduledJob>[2]) =>
    runScheduledJob(db, options.dataDir, row);
  const stopScheduler = startScheduler(handle.db, runSchedule);
  const server = Bun.serve({
    hostname: "0.0.0.0",
    port: options.port ?? 0,
    maxRequestBodySize: 2_000_000,
    async fetch(request) {
      const url = new URL(request.url);
      const secure = requestIsSecure(request);
      const authed = !secret || sessionValid(readSessionCookie(request.headers.get("cookie")), secret);
      if (url.pathname === "/health" && request.method === "GET") {
        return json({
          ok: true,
          mode: process.env.LLM_ENABLED === "true" ? "llm" : "training",
          locked: secret.length > 0,
          browser: browserEnabled(),
        });
      }
      if (url.pathname === "/auth/status" && request.method === "GET") {
        return json({ required: secret.length > 0, ok: authed });
      }
      if (url.pathname === "/auth/login" && request.method === "POST") {
        if (!secret) return json({ ok: true });
        const ip = clientAddress(server, request);
        if (!limiter.allowed(ip).ok) {
          return json({ error: "Too many tries. Wait a few minutes and try again." }, 429);
        }
        let body: unknown;
        try {
          body = await request.json();
        } catch {
          return json({ error: "Send the passcode as JSON." }, 400);
        }
        const given = body && typeof body === "object" && "passcode" in body ? String((body as { passcode: unknown }).passcode) : "";
        if (!passcodeMatches(given, secret)) {
          limiter.failure(ip);
          return json({ error: "That passcode is wrong." }, 401);
        }
        limiter.clear(ip);
        const headers = new Headers(securityHeaders);
        headers.set("content-type", "application/json; charset=utf-8");
        headers.set("set-cookie", sessionCookie(issueSession(secret), secure));
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
      }
      if (url.pathname === "/auth/logout" && request.method === "POST") {
        const headers = new Headers(securityHeaders);
        headers.set("content-type", "application/json; charset=utf-8");
        headers.set("set-cookie", clearSessionCookie(secure));
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
      }
      if (url.pathname === "/api/observe") {
        if (!authed) return json({ error: "Passcode required." }, 401);
        try {
          if (request.method === "GET") return json({ observations: await listObservations(handle.db) });
          if (request.method === "DELETE") {
            let body: unknown = {};
            try {
              body = await request.json();
            } catch {
              return json({ error: "Send the session key as JSON." }, 400);
            }
            return json(await deleteObservation(handle.db, body));
          }
          if (request.method !== "POST") return json({ error: "Use POST." }, 405);
          let body: unknown;
          try {
            body = await request.json();
          } catch {
            return json({ error: "Send a JSON body." }, 400);
          }
          return json(await applyObservation(handle.db, body));
        } catch (error) {
          if (error instanceof ObserveError) return json({ error: error.message }, error.status);
          console.error(error instanceof Error ? error.message : "observe failed");
          return json({ error: "That observation couldn't be saved." }, 500);
        }
      }
      const extra = await handleAppRoutes({
        request,
        url,
        authed,
        locked: secret.length > 0,
        db: handle.db,
        dataDir: options.dataDir,
        runSchedule,
        json,
        withSecurity,
      });
      if (extra) return extra;
      if (url.pathname === "/actions") {
        if (!authed) return json({ error: "Passcode required." }, 401);
        if (request.method !== "POST") return json({ error: "Use POST." }, 405);
        let body: unknown;
        try {
          body = await request.json();
        } catch {
          return json({ error: "Send a JSON body." }, 400);
        }
        if (!body || typeof body !== "object") return json({ error: "Send a JSON object." }, 400);
        const record = body as { action?: unknown; args?: unknown };
        if (typeof record.action !== "string" || !(record.action in actions)) {
          return json({ error: "Unknown action." }, 404);
        }
        const action = actions[record.action];
        if (!action) return json({ error: "Unknown action." }, 404);
        const parsed = action.request.safeParse(record.args ?? {});
        if (!parsed.success) {
          return json({ error: parsed.error.issues[0]?.message ?? "Check those fields." }, 400);
        }
        try {
          const result = await action.handler(ctx, parsed.data as never);
          const checked = action.response.safeParse(result);
          if (!checked.success) return json({ error: "The action returned something unexpected." }, 500);
          return json(checked.data);
        } catch (error) {
          const message = error instanceof Error ? error.message : "That didn't work.";
          const status = /no longer exists|not found/i.test(message) ? 404 : 400;
          if (!(error instanceof Error) || !/no longer exists|isn't allowed|can't|Can't|Give |Type |Write |That /.test(message)) {
            console.error(message);
          }
          return json({ error: message }, status);
        }
      }
      if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "Not found." }, 404);
      return serveClient(clientDir, url.pathname);
    },
  });
  return {
    port: server.port ?? 0,
    stop() {
      stopScheduler();
      void shutdownBrowser();
      server.stop(true);
      handle.close();
    },
  };
}

export function clientDirFromHere(): string {
  return path.resolve(import.meta.dir, "../../client/dist");
}
