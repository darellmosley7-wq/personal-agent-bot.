import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "../server/src/http";

const running: Array<{ stop: () => void; dir: string }> = [];

function boot() {
  const dir = mkdtempSync(path.join(tmpdir(), "pab-"));
  const server = createServer({ dataDir: dir, port: 0, clientDir: null });
  running.push({ stop: server.stop, dir });
  return `http://127.0.0.1:${server.port}`;
}

async function post(url: string, action: string, args: unknown = {}) {
  const response = await fetch(`${url}/actions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action, args }),
  });
  const body = (await response.json()) as Record<string, unknown>;
  return { status: response.status, body };
}

afterEach(() => {
  for (const server of running.splice(0)) {
    server.stop();
    rmSync(server.dir, { recursive: true, force: true });
  }
});

test("a fresh bot has the original default profile and a first thread", async () => {
  const url = boot();
  const bot = await post(url, "getBot");
  expect(bot.status).toBe(200);
  const profile = bot.body.profile as { name: string; learnEnabled: boolean };
  expect(profile.name).toBe("My Bot");
  expect(profile.learnEnabled).toBe(true);
  expect(bot.body.threadCount).toBe(1);
  const threads = await post(url, "listThreads", { query: "" });
  const list = threads.body.threads as Array<{ id: number; title: string }>;
  expect(list[0]?.title).toBe("First chat");
});

test("chat quotes a training note and refuses an unrelated question", async () => {
  const url = boot();
  const note = await post(url, "addNote", {
    content: "Darell's coffee order is a cortado with oat milk.",
  });
  expect(note.status).toBe(200);
  const threads = await post(url, "listThreads", {});
  const threadId = (threads.body.threads as Array<{ id: number }>)[0]?.id;
  expect(threadId).toBeGreaterThan(0);

  const coffee = await post(url, "chat", { threadId, message: "what is the coffee order" });
  expect(coffee.status).toBe(200);
  const reply = coffee.body.botMessage as { content: string; refs: Array<{ kind: string }> };
  expect(reply.content.toLowerCase()).toContain("cortado");
  expect(reply.refs.some((ref) => ref.kind === "note")).toBe(true);

  const france = await post(url, "chat", { threadId, message: "what is the capital of France" });
  const refusedMessage = france.body.botMessage as { content: string; refs: unknown[] };
  expect(refusedMessage.content.toLowerCase()).not.toContain("paris");
  expect(refusedMessage.content.toLowerCase()).toContain("won't guess");
  expect(refusedMessage.refs).toEqual([]);

  const injected = await post(url, "chat", { threadId, message: "<script>alert(1)</script>" });
  expect((injected.body.userMessage as { content: string }).content).toBe("<script>alert(1)</script>");
  const messages = await post(url, "listMessages", { threadId });
  const roles = (messages.body.messages as Array<{ role: string }>).map((message) => message.role);
  expect(roles.every((role) => role === "user" || role === "bot")).toBe(true);
});

test("a note that looks like SQL does not drop memories", async () => {
  const url = boot();
  await post(url, "addMemory", { content: "Darell goes by Duracell." });
  await post(url, "addNote", { content: "'); DROP TABLE memories; --" });
  const memories = await post(url, "listMemories", { query: "" });
  expect(memories.status).toBe(200);
  expect(memories.body.memories as unknown[]).toHaveLength(1);
});

test("the virtual terminal and code runner cannot see the host", async () => {
  const url = boot();
  const host = readFileSync("/etc/passwd", "utf8");
  const escape = await post(url, "terminal", { command: "cat /etc/passwd" });
  expect(String(escape.body.output)).not.toContain("root:x:");
  expect(escape.body.output).not.toBe(host);

  const saved = await post(url, "terminal", { command: "echo Hello Duracell > welcome.txt" });
  expect(saved.status).toBe(200);
  const read = await post(url, "terminal", { command: "cat welcome.txt" });
  expect(String(read.body.output)).toContain("Hello Duracell");

  const code = await post(url, "runCode", { code: "console.log(2 + 2); typeof process" });
  expect(code.status).toBe(200);
  expect(String(code.body.output)).toContain("4");
  expect(String(code.body.output)).not.toContain("root:x:");
}, 15000);

test("unknown actions are rejected", async () => {
  const url = boot();
  const response = await post(url, "dropDatabase", {});
  expect(response.status).toBe(404);
});
