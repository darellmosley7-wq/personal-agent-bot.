import type { z } from "zod";
import { browserClick, browserEnabled, browserOpen, browserRead, browserScreenshot, browserType } from "./browser";
import type { BotDb } from "./db";
import { completeLocal, llmSettings } from "./inference";
import { enqueuePhoneAction, phoneResult } from "./phone";
import { createSchedule, deleteSchedule, listSchedules, pauseSchedule, type ScheduleKind } from "./schedules";
import { fetchPage, webSearch } from "./web";

export type ToolActivity = {
  tool: string;
  label: string;
  detail?: string;
  image?: string;
};

type ToolArgs = Record<string, unknown>;

type ToolOutcome = {
  body: unknown;
  label: string;
  detail?: string;
  image?: string;
};

type ToolCall = {
  id?: string;
  function?: { name?: string; arguments?: string | ToolArgs };
};

const replyHint =
  'When you are ready to answer, reply with one JSON object and no markdown: {"reply":"...", "followUps":["..."], "fileOps":[]}. followUps has at most 3 short strings the owner might send next. fileOps is usually empty; use it only when the owner asked you to change a file in the virtual computer.';

function toolList(): Array<{ type: "function"; function: { name: string; description: string; parameters: Record<string, unknown> } }> {
  const tools = [
    fn("web_search", "Search the public web. Returns titles, URLs, and snippets.", { query: { type: "string" } }, ["query"]),
    fn("fetch_page", "Read a public http or https page and return its title and an excerpt.", { url: { type: "string" } }, ["url"]),
    fn(
      "create_schedule",
      "Create a reminder or recurring task. kind is once, interval, or daily. once needs runAt (ISO time). interval needs intervalMinutes and/or intervalHours. daily needs dailyTime as HH:MM. Timezone defaults to America/New_York.",
      {
        title: { type: "string" },
        prompt: { type: "string" },
        kind: { type: "string", enum: ["once", "interval", "daily"] },
        runAt: { type: "string" },
        intervalMinutes: { type: "number" },
        intervalHours: { type: "number" },
        dailyTime: { type: "string" },
        timezone: { type: "string" },
      },
      ["title", "prompt", "kind"],
    ),
    fn("list_schedules", "List reminders and recurring tasks.", {}, []),
    fn("pause_schedule", "Pause a schedule by id.", { id: { type: "number" } }, ["id"]),
    fn("delete_schedule", "Delete a schedule by id.", { id: { type: "number" } }, ["id"]),
    fn("phone_launch", "Open an app on the owner's Android phone by name or package.", { app: { type: "string" } }, ["app"]),
    fn(
      "phone_tap",
      "Tap something on the phone. Pass visible text, or x and y coordinates.",
      { text: { type: "string" }, x: { type: "number" }, y: { type: "number" } },
      [],
    ),
    fn("phone_type", "Type text into a field on the phone. Password fields wait for confirmation.", { text: { type: "string" }, field: { type: "string" } }, ["text"]),
    fn("phone_scroll", "Scroll the phone screen up or down.", { direction: { type: "string", enum: ["up", "down"] } }, ["direction"]),
    fn("phone_key", "Press Back, Home, or Recents on the phone.", { key: { type: "string", enum: ["back", "home", "recents"] } }, ["key"]),
    fn("phone_read", "Ask the phone for the current screen's package name and visible text.", {}, []),
  ];
  if (browserEnabled()) {
    tools.push(
      fn("browser_open", "Open a URL in the built-in browser.", { url: { type: "string" } }, ["url"]),
      fn("browser_click", "Click a CSS selector or visible text in the built-in browser.", { target: { type: "string" } }, ["target"]),
      fn("browser_type", "Type into a CSS selector in the built-in browser.", { selector: { type: "string" }, text: { type: "string" } }, ["selector", "text"]),
      fn("browser_read", "Read the title and text of the open browser page.", {}, []),
      fn("browser_screenshot", "Take a screenshot of the open browser page.", {}, []),
    );
  }
  return tools;
}

function fn(name: string, description: string, properties: Record<string, unknown>, required: string[]) {
  return {
    type: "function" as const,
    function: {
      name,
      description,
      parameters: { type: "object", properties, required, additionalProperties: false },
    },
  };
}

function str(args: ToolArgs, key: string): string {
  const value = args[key];
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

function num(args: ToolArgs, key: string): number | undefined {
  const value = args[key];
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(parsed) ? parsed : undefined;
}

function clip(text: string, max = 80): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

async function runTool(name: string, args: ToolArgs, db: BotDb, dataDir: string): Promise<ToolOutcome> {
  switch (name) {
    case "web_search": {
      const query = str(args, "query");
      const found = await webSearch(query);
      return { label: "Searched the web", detail: clip(query), body: found };
    }
    case "fetch_page": {
      const page = await fetchPage(str(args, "url"));
      return { label: "Read a page", detail: clip(page.title || page.url), body: page };
    }
    case "create_schedule": {
      const kind = str(args, "kind") as ScheduleKind;
      const created = await createSchedule(db, {
        title: str(args, "title"),
        prompt: str(args, "prompt"),
        kind,
        runAt: str(args, "runAt") || null,
        intervalMinutes: num(args, "intervalMinutes") ?? null,
        intervalHours: num(args, "intervalHours") ?? null,
        dailyTime: str(args, "dailyTime") || null,
        timezone: str(args, "timezone") || null,
      });
      return { label: "Set a reminder", detail: clip(created.title), body: created };
    }
    case "list_schedules": {
      const schedules = await listSchedules(db);
      return { label: "Checked schedules", detail: String(schedules.length), body: { schedules } };
    }
    case "pause_schedule": {
      const id = num(args, "id");
      if (!id) throw new Error("Give the schedule id.");
      const paused = await pauseSchedule(db, id);
      return { label: "Paused a schedule", detail: clip(paused.title), body: paused };
    }
    case "delete_schedule": {
      const id = num(args, "id");
      if (!id) throw new Error("Give the schedule id.");
      await deleteSchedule(db, id);
      return { label: "Deleted a schedule", detail: `#${id}`, body: { ok: true, id } };
    }
    case "phone_launch":
    case "phone_tap":
    case "phone_type":
    case "phone_scroll":
    case "phone_key":
    case "phone_read": {
      const kind = name.replace("phone_", "") === "key" ? "key" : name.slice("phone_".length);
      const mapped = kind === "scroll" ? "scroll" : kind;
      const queued = await enqueuePhoneAction(db, { kind: mapped, payload: args });
      const result = queued.id ? await phoneResult(db, queued.id) : null;
      const labels: Record<string, string> = {
        phone_launch: "Asked the phone to open an app",
        phone_tap: "Asked the phone to tap",
        phone_type: "Asked the phone to type",
        phone_scroll: "Asked the phone to scroll",
        phone_key: "Asked the phone to press a key",
        phone_read: "Asked the phone for the screen",
      };
      const detail = clip(str(args, "app") || str(args, "text") || str(args, "key") || str(args, "direction") || queued.status);
      return { label: labels[name] ?? "Asked the phone", detail, body: { ...queued, result } };
    }
    case "browser_open": {
      const opened = await browserOpen(str(args, "url"));
      return { label: "Opened a page", detail: clip(opened.title || opened.url), body: opened };
    }
    case "browser_click": {
      const clicked = await browserClick(str(args, "target") || str(args, "selector_or_text"));
      return { label: "Clicked", detail: clip(clicked.clicked), body: clicked };
    }
    case "browser_type": {
      const typed = await browserType(str(args, "selector"), str(args, "text"));
      return { label: "Typed", detail: clip(str(args, "selector")), body: typed };
    }
    case "browser_read": {
      const read = await browserRead();
      return { label: "Read the browser", detail: clip(read.title || read.url), body: read };
    }
    case "browser_screenshot": {
      const shot = await browserScreenshot(dataDir);
      return { label: "Took a screenshot", detail: clip(shot.url), image: shot.image, body: { url: shot.url, image: shot.image } };
    }
    default:
      throw new Error(`Unknown tool ${name}.`);
  }
}

function parseArgs(raw: string | ToolArgs | undefined): ToolArgs {
  if (!raw) return {};
  if (typeof raw === "object") return raw;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as ToolArgs;
  } catch {
    return {};
  }
  return {};
}

function parseModelReply<T>(text: string, schema: z.ZodType<T>): T | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const fenced = trimmed.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const candidates = [fenced];
  const start = fenced.indexOf("{");
  const end = fenced.lastIndexOf("}");
  if (start >= 0 && end > start) candidates.push(fenced.slice(start, end + 1));
  for (const candidate of candidates) {
    try {
      const parsed = schema.safeParse(JSON.parse(candidate));
      if (parsed.success) return parsed.data;
    } catch {
      /* try the next shape */
    }
  }
  const plain = schema.safeParse({ reply: trimmed, followUps: [], fileOps: [] });
  return plain.success ? plain.data : null;
}

async function callChat(messages: unknown[], tools: ReturnType<typeof toolList>, timeoutMs: number): Promise<{ content: string; toolCalls: ToolCall[] }> {
  const settings = llmSettings();
  if (!settings) throw new Error("The model is off.");
  const response = await fetch(`${settings.base}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${settings.key}` },
    body: JSON.stringify({
      model: settings.model,
      temperature: 0.2,
      messages,
      tools: tools.length > 0 ? tools : undefined,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`status ${response.status}`);
  const payload = (await response.json()) as { choices?: Array<{ message?: { content?: string | null; tool_calls?: ToolCall[] } }> };
  const message = payload.choices?.[0]?.message;
  return { content: message?.content ?? "", toolCalls: message?.tool_calls ?? [] };
}

type ChatTransport = (messages: unknown[], tools: ReturnType<typeof toolList>, timeoutMs: number) => Promise<{ content: string; toolCalls: ToolCall[] }>;

export async function runAgentTurn<T>(
  prompt: string,
  opts: { system?: string; schema: z.ZodType<T>; db: BotDb; dataDir?: string; timeout_secs?: number; transport?: ChatTransport },
): Promise<T & { activity: ToolActivity[] }> {
  const system = opts.system ?? "";
  const activity: ToolActivity[] = [];
  if (!opts.transport && !llmSettings()) {
    const local = completeLocal(prompt, { system, schema: opts.schema });
    return { ...local, activity };
  }
  const chat = opts.transport ?? callChat;
  const dataDir = opts.dataDir ?? "";
  const tools = toolList();
  const messages: unknown[] = [
    {
      role: "system",
      content: `${system}\n\n${replyHint}\n\nUse tools when the owner asks you to look something up, read a page, set a reminder, or use their phone${browserEnabled() ? " or the built-in browser" : ""}. Do not invent search results. Sensitive phone actions wait for the owner to confirm on the phone.`,
    },
    { role: "user", content: prompt },
  ];
  const deadline = Date.now() + Math.min(opts.timeout_secs ?? 60, 90) * 1000;
  try {
    for (let step = 0; step < 6; step += 1) {
      const remaining = deadline - Date.now();
      if (remaining < 2_000) break;
      const force = step === 5;
      const turn = await chat(messages, force ? [] : tools, Math.min(remaining, 45_000));
      if (!force && turn.toolCalls.length > 0) {
        messages.push({ role: "assistant", content: turn.content || "", tool_calls: turn.toolCalls });
        for (const call of turn.toolCalls) {
          const name = call.function?.name ?? "";
          const args = parseArgs(call.function?.arguments);
          let outcome: ToolOutcome;
          try {
            outcome = await runTool(name, args, opts.db, dataDir);
          } catch (error) {
            const message = error instanceof Error ? error.message : "That tool failed.";
            outcome = { label: "Tried a tool", detail: clip(name), body: { error: message } };
          }
          activity.push({ tool: name || "tool", label: outcome.label, detail: outcome.detail, image: outcome.image });
          messages.push({
            role: "tool",
            tool_call_id: call.id ?? `call_${step}`,
            content: JSON.stringify(outcome.body).slice(0, 6000),
          });
        }
        continue;
      }
      const parsed = parseModelReply(turn.content, opts.schema);
      if (parsed) return { ...parsed, activity };
      if (turn.content.trim()) {
        const plain = opts.schema.safeParse({ reply: turn.content.trim(), followUps: [], fileOps: [] });
        if (plain.success) return { ...plain.data, activity };
      }
    }
  } catch (error) {
    console.error(`LLM tool loop failed (${error instanceof Error ? error.name : "Error"})`);
    if (activity.length === 0) {
      const local = completeLocal(prompt, { system, schema: opts.schema });
      return { ...local, activity };
    }
  }
  if (activity.length > 0) {
    const summary = activity.map((item) => (item.detail ? `${item.label}: ${item.detail}` : item.label)).join(" ");
    const fallback = opts.schema.safeParse({
      reply: summary || "I used a tool but couldn't finish the reply.",
      followUps: [],
      fileOps: [],
    });
    if (fallback.success) return { ...fallback.data, activity };
  }
  const local = completeLocal(prompt, { system, schema: opts.schema });
  return { ...local, activity };
}
