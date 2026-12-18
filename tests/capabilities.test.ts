import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { runAgentTurn } from "../server/src/agent";
import { openDatabase } from "../server/src/db";
import { createServer } from "../server/src/http";
import { initialNextRun, nextDailyRun } from "../server/src/schedules";
import { assertPublicUrl, extractReadable, isBlockedAddress, parseDuckDuckGoHtml, parseDuckDuckGoLite } from "../server/src/web";

const running: Array<{ stop: () => void; dir: string }> = [];

function boot(passcode?: string) {
  const dir = mkdtempSync(path.join(tmpdir(), "pab-cap-"));
  const server = createServer({ dataDir: dir, port: 0, clientDir: null, passcode });
  running.push({ stop: server.stop, dir });
  return `http://127.0.0.1:${server.port}`;
}

afterEach(() => {
  for (const server of running.splice(0)) {
    server.stop();
    rmSync(server.dir, { recursive: true, force: true });
  }
});

const html = `
<a class="result__a" href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fguide&amp;rut=1">Example Guide</a>
<a class="result__snippet" href="https://example.com/guide">A short <b>snippet</b> about examples.</a>
<a class="result__a" href="https://other.test/page">Other</a>
<div class="result__snippet">Second snippet</div>
`;

test("duckduckgo parsers keep titles, real urls, and snippets", () => {
  const hits = parseDuckDuckGoHtml(html);
  expect(hits[0]?.title).toBe("Example Guide");
  expect(hits[0]?.url).toBe("https://example.com/guide");
  expect(hits[0]?.snippet.toLowerCase()).toContain("snippet");
  expect(hits[1]?.url).toBe("https://other.test/page");
  const lite = parseDuckDuckGoLite(`
    <a class="result-link" href="https://docs.example/start">Start here</a>
    The first step is to sign in.
    <a class="result-link" href="https://docs.example/next">Next</a>
  `);
  expect(lite[0]?.title).toBe("Start here");
  expect(lite[0]?.url).toBe("https://docs.example/start");
  expect(lite[0]?.snippet.toLowerCase()).toContain("sign in");
});

test("page reading rejects private addresses and extracts text", async () => {
  expect(isBlockedAddress("127.0.0.1")).toBe(true);
  expect(isBlockedAddress("10.1.2.3")).toBe(true);
  expect(isBlockedAddress("192.168.1.9")).toBe(true);
  expect(isBlockedAddress("169.254.169.254")).toBe(true);
  expect(isBlockedAddress("8.8.8.8")).toBe(false);
  await expect(assertPublicUrl("http://127.0.0.1/secret")).rejects.toThrow(/isn't public/);
  await expect(assertPublicUrl("http://localhost/admin")).rejects.toThrow(/isn't public/);
  await expect(assertPublicUrl("file:///etc/passwd")).rejects.toThrow(/http/);
  await expect(assertPublicUrl("http://1.1.1.1/")).resolves.toBeInstanceOf(URL);
  const readable = extractReadable("<html><title>Hello &amp; co</title><style>x{}</style><script>alert(1)</script><p>Visible text</p></html>");
  expect(readable.title).toBe("Hello & co");
  expect(readable.excerpt).toContain("Visible text");
  expect(readable.excerpt).not.toContain("alert");
});

test("daily reminders use the New York clock", () => {
  const winter = nextDailyRun("09:30", "America/New_York", new Date("2026-01-15T15:00:00Z"));
  expect(winter.toISOString()).toBe("2026-01-16T14:30:00.000Z");
  const summer = nextDailyRun("9:30", "America/New_York", new Date("2026-07-15T15:00:00Z"));
  expect(summer.toISOString()).toBe("2026-07-16T13:30:00.000Z");
  const soon = initialNextRun(
    { title: "n", prompt: "p", kind: "interval", intervalMinutes: 30 },
    new Date("2026-03-01T00:00:00Z"),
  );
  expect(soon.next.toISOString()).toBe("2026-03-01T00:30:00.000Z");
  expect(soon.timezone).toBe("America/New_York");
});

test("a due reminder runs into the chat and the notification feed", async () => {
  const url = boot();
  const created = await fetch(`${url}/api/schedules`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      title: "Stretch",
      prompt: "Remind me to stretch",
      kind: "once",
      runAt: new Date().toISOString(),
    }),
  });
  expect(created.status).toBe(200);
  const tick = await fetch(`${url}/api/schedules/tick`, { method: "POST" });
  expect(tick.status).toBe(200);
  const body = (await tick.json()) as { ran: number };
  expect(body.ran).toBe(1);
  const notes = await fetch(`${url}/api/notifications?after=0`).then((response) => response.json()) as {
    notifications: Array<{ title: string; body: string }>;
  };
  expect(notes.notifications[0]?.title).toBe("Stretch");
  expect(notes.notifications[0]?.body.length).toBeGreaterThan(0);
  const threads = await fetch(`${url}/actions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "listThreads", args: {} }),
  }).then((response) => response.json()) as { threads: Array<{ id: number; title: string }> };
  const reminders = threads.threads.find((thread) => thread.title === "Reminders");
  expect(reminders?.id).toBeGreaterThan(0);
  const messages = await fetch(`${url}/actions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "listMessages", args: { threadId: reminders?.id } }),
  }).then((response) => response.json()) as { messages: Array<{ role: string; content: string; activity: unknown[] }> };
  expect(messages.messages.some((message) => message.role === "user" && message.content.includes("stretch"))).toBe(true);
  expect(messages.messages.some((message) => message.role === "bot" && Array.isArray(message.activity))).toBe(true);
  const again = await fetch(`${url}/api/schedules`).then((response) => response.json()) as { schedules: Array<{ status: string }> };
  expect(again.schedules[0]?.status).toBe("done");
});

test("paused schedules do not run, and the tick route stays locked", async () => {
  const url = boot("owner-secret");
  const open = await fetch(`${url}/api/schedules/tick`, { method: "POST" });
  expect(open.status).toBe(401);
  const previous = process.env.CRON_SECRET;
  process.env.CRON_SECRET = "cron-token";
  try {
    const ping = await fetch(`${url}/api/schedules/tick`, { headers: { "x-cron-secret": "cron-token" } });
    expect(ping.status).toBe(200);
  } finally {
    if (previous === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = previous;
  }
  const login = await fetch(`${url}/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passcode: "owner-secret" }),
  });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const created = await fetch(`${url}/api/schedules`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ title: "Later", prompt: "Say hello", kind: "interval", intervalMinutes: 15 }),
  });
  const schedule = ((await created.json()) as { schedule: { id: number } }).schedule;
  const paused = await fetch(`${url}/api/schedules/${schedule.id}/pause`, { method: "POST", headers: { cookie } });
  expect(paused.status).toBe(200);
  const tick = await fetch(`${url}/api/schedules/tick`, { method: "POST", headers: { cookie } });
  expect(((await tick.json()) as { ran: number }).ran).toBe(0);
});

test("phone actions wait for confirmation and stop cancels them", async () => {
  const url = boot();
  const dir = mkdtempSync(path.join(tmpdir(), "pab-phone-"));
  const handle = openDatabase(dir);
  try {
    const result = await runAgentTurn("open my bank", {
      db: handle.db,
      schema: z.object({
        reply: z.string(),
        followUps: z.array(z.string()).default([]),
        fileOps: z.array(z.string()).default([]),
      }),
      transport: async (messages) => {
        const used = messages.some((message) => (message as { role?: string }).role === "tool");
        if (!used) {
          return {
            content: "",
            toolCalls: [{ id: "call_bank", function: { name: "phone_launch", arguments: JSON.stringify({ app: "Chase" }) } }],
          };
        }
        return { content: JSON.stringify({ reply: "Confirm that on your phone.", followUps: [], fileOps: [] }), toolCalls: [] };
      },
    });
    expect(result.reply).toContain("Confirm");
    expect(result.activity[0]?.tool).toBe("phone_launch");
    expect(result.activity[0]?.label).toContain("phone");
  } finally {
    handle.close();
    rmSync(dir, { recursive: true, force: true });
  }

  const { enqueuePhoneAction } = await import("../server/src/phone");
  const phoneDir = mkdtempSync(path.join(tmpdir(), "pab-phone-api-"));
  const phoneDb = openDatabase(phoneDir);
  try {
    const queued = await enqueuePhoneAction(phoneDb.db, { kind: "type", payload: { text: "my password is swordfish", field: "password" } });
    expect(queued.status).toBe("needs_confirm");
    expect(queued.sensitive).toBe(true);
  } finally {
    phoneDb.close();
    rmSync(phoneDir, { recursive: true, force: true });
  }

  const server = boot();
  const sensitive = await fetch(`${server}/api/phone/poll`);
  expect(sensitive.status).toBe(200);
  const direct = await fetch(`${server}/api/phone/stop`, { method: "POST" });
  expect(direct.status).toBe(200);
  const status = (await fetch(`${server}/api/phone/status`).then((response) => response.json())) as { stopped: boolean };
  expect(status.stopped).toBe(true);
  const resume = await fetch(`${server}/api/phone/resume`, { method: "POST" });
  expect(resume.status).toBe(200);
});

test("the tool loop can search-shaped tools and normal chat still refuses guesses", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "pab-loop-"));
  const handle = openDatabase(dir);
  try {
    const result = await runAgentTurn("any reminders?", {
      db: handle.db,
      schema: z.object({
        reply: z.string().min(1),
        followUps: z.array(z.string()).default([]),
        fileOps: z.array(z.object({ op: z.string(), name: z.string(), content: z.string().optional() })).default([]),
      }),
      transport: async (messages) => {
        const used = messages.some((message) => (message as { role?: string }).role === "tool");
        if (!used) {
          return {
            content: "",
            toolCalls: [
              { id: "call_list", function: { name: "list_schedules", arguments: "{}" } },
              { id: "call_make", function: { name: "create_schedule", arguments: JSON.stringify({ title: "News", prompt: "Summarize the news", kind: "daily", dailyTime: "08:00", timezone: "America/New_York" }) } },
            ],
          };
        }
        return { content: JSON.stringify({ reply: "I set a daily news reminder.", followUps: ["Show my schedules"], fileOps: [] }), toolCalls: [] };
      },
    });
    expect(result.reply).toContain("news reminder");
    expect(result.activity.map((item) => item.tool)).toEqual(["list_schedules", "create_schedule"]);
    const schedules = await handle.db.query.schedules.findMany();
    expect(schedules).toHaveLength(1);
    expect(schedules[0]?.dailyTime).toBe("08:00");
  } finally {
    handle.close();
    rmSync(dir, { recursive: true, force: true });
  }

  const url = boot();
  const health = (await fetch(`${url}/health`).then((response) => response.json())) as { ok: boolean; browser: boolean; mode: string };
  expect(health.ok).toBe(true);
  expect(health.browser).toBe(false);
  expect(health.mode).toBe("training");
  const threads = await fetch(`${url}/actions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "listThreads", args: {} }),
  }).then((response) => response.json()) as { threads: Array<{ id: number }> };
  const chat = await fetch(`${url}/actions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "chat", args: { threadId: threads.threads[0]?.id, message: "what is the capital of France" } }),
  }).then((response) => response.json()) as { botMessage: { content: string; activity: unknown[] } };
  expect(chat.botMessage.content.toLowerCase()).toContain("won't guess");
  expect(chat.botMessage.activity).toEqual([]);
});
