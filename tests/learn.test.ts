import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "../server/src/http";

const running: Array<{ stop: () => void; dir: string }> = [];

function boot() {
  const dir = mkdtempSync(path.join(tmpdir(), "pab-learn-"));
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
  const body = (await response.json()) as Record<string, any>;
  return { status: response.status, body };
}

afterEach(() => {
  for (const server of running.splice(0)) {
    server.stop();
    rmSync(server.dir, { recursive: true, force: true });
  }
});

test("a looked-at task is only trained after it is saved, then chat walks the steps", async () => {
  const url = boot();
  const draft = await post(url, "prepareLearnedTask", {
    transcript: "Grind the beans. Pull a cortado.",
    cues: [
      { at: 3, text: "Grind the beans." },
      { at: 12, text: "Pull a cortado." },
    ],
    frames: [],
  });
  expect(draft.status).toBe(200);
  expect(draft.body.source).toBe("narration");
  expect(draft.body.steps.join(" ")).toContain("Grind the beans");
  const before = await post(url, "listLearnedTasks", {});
  expect(before.body.tasks).toEqual([]);

  const saved = await post(url, "saveLearnedTask", {
    title: "Brew a cortado",
    steps: draft.body.steps,
    transcript: draft.body.transcript,
    frames: [],
  });
  expect(saved.status).toBe(200);

  const threads = await post(url, "listThreads", { query: "" });
  const threadId = threads.body.threads[0].id as number;
  const chat = await post(url, "chat", { threadId, message: "how do I brew a cortado" });
  expect(chat.status).toBe(200);
  const reply = chat.body.botMessage.content as string;
  expect(reply.toLowerCase()).toContain("here's how");
  expect(reply).toContain("Grind the beans");
  expect(reply).toContain("Pull a cortado");

  const removed = await post(url, "deleteLearnedTask", { id: saved.body.id });
  expect(removed.status).toBe(200);
  const notes = await post(url, "listTraining", { query: "cortado" });
  expect(notes.body.notes).toEqual([]);
});
