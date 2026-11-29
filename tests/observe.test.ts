import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "../server/src/http";

const running: Array<{ stop: () => void; dir: string }> = [];

function boot(passcode?: string) {
  const dir = mkdtempSync(path.join(tmpdir(), "pab-observe-"));
  const server = createServer({ dataDir: dir, port: 0, clientDir: null, passcode });
  running.push({ stop: server.stop, dir });
  return `http://127.0.0.1:${server.port}`;
}

async function login(url: string, passcode: string): Promise<string> {
  const response = await fetch(`${url}/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passcode }),
  });
  expect(response.status).toBe(200);
  return (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

function jpeg(token: string) {
  return `data:image/jpeg;base64,${token}`;
}

afterEach(() => {
  for (const server of running.splice(0)) {
    server.stop();
    rmSync(server.dir, { recursive: true, force: true });
  }
});

test("observations require the passcode and are not saved as training", async () => {
  const url = boot("phone-pass");
  const blocked = await fetch(`${url}/api/observe`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sessionKey: "session-phone-1", status: "open", cues: [{ at: 1, text: "Open settings." }] }),
  });
  expect(blocked.status).toBe(401);

  const cookie = await login(url, "phone-pass");
  const posted = await fetch(`${url}/api/observe`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({
      sessionKey: "session-phone-1",
      status: "open",
      cues: [{ at: 1, text: "Open settings." }],
      frames: [{ at: 2, image: jpeg("aaaa") }],
    }),
  });
  expect(posted.status).toBe(200);
  const saved = (await posted.json()) as { status: string; transcript: string; frames: unknown[] };
  expect(saved.status).toBe("open");
  expect(saved.transcript).toContain("Open settings.");
  expect(saved.frames).toHaveLength(1);

  const ready = await fetch(`${url}/api/observe`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ sessionKey: "session-phone-1", status: "ready" }),
  });
  expect(ready.status).toBe(200);

  const listed = await fetch(`${url}/api/observe`, { headers: { cookie } });
  const body = (await listed.json()) as { observations: Array<{ status: string; sessionKey: string }> };
  expect(body.observations.map((row) => row.sessionKey)).toContain("session-phone-1");
  expect(body.observations.find((row) => row.sessionKey === "session-phone-1")?.status).toBe("ready");

  const tasks = await fetch(`${url}/actions`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ action: "listLearnedTasks", args: {} }),
  });
  const taskBody = (await tasks.json()) as { tasks: unknown[] };
  expect(taskBody.tasks).toEqual([]);

  const notes = await fetch(`${url}/actions`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ action: "listTraining", args: { query: "settings" } }),
  });
  const noteBody = (await notes.json()) as { notes: unknown[] };
  expect(noteBody.notes).toEqual([]);

  const again = await fetch(`${url}/api/observe`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ sessionKey: "session-phone-1", status: "open", cues: [{ at: 3, text: "Too late." }] }),
  });
  expect(again.status).toBe(409);

  const removed = await fetch(`${url}/api/observe`, {
    method: "DELETE",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ sessionKey: "session-phone-1" }),
  });
  expect(removed.status).toBe(200);
  const after = (await (await fetch(`${url}/api/observe`, { headers: { cookie } })).json()) as { observations: unknown[] };
  expect(after.observations).toEqual([]);
});

test("a long capture keeps a spread of frames and drops a bad image", async () => {
  const url = boot();
  for (let at = 0; at < 9; at += 1) {
    const response = await fetch(`${url}/api/observe`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        sessionKey: "session-spread-1",
        status: "open",
        frames: [{ at, image: at === 3 ? "not-an-image" : jpeg(`frame${at}`) }],
      }),
    });
    expect(response.status).toBe(200);
  }
  const listed = (await (await fetch(`${url}/api/observe`)).json()) as {
    observations: Array<{ frames: Array<{ at: number }> }>;
  };
  const frames = listed.observations[0]?.frames ?? [];
  expect(frames.length).toBeLessThanOrEqual(8);
  expect(frames[0]?.at).toBe(0);
  expect(frames[frames.length - 1]?.at).toBe(8);
  expect(frames.some((frame) => frame.at === 3)).toBe(false);
});

test("a new session closes the previous open one for review", async () => {
  const url = boot();
  await fetch(`${url}/api/observe`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sessionKey: "session-older-1", status: "open", cues: [{ at: 1, text: "First task." }] }),
  });
  await fetch(`${url}/api/observe`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sessionKey: "session-newer-1", status: "open", cues: [{ at: 1, text: "Second task." }] }),
  });
  const listed = (await (await fetch(`${url}/api/observe`)).json()) as {
    observations: Array<{ sessionKey: string; status: string }>;
  };
  expect(listed.observations.find((row) => row.sessionKey === "session-older-1")?.status).toBe("ready");
  expect(listed.observations.find((row) => row.sessionKey === "session-newer-1")?.status).toBe("open");
});
