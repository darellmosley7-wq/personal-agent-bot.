import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "../server/src/http";

const running: Array<{ stop: () => void; dir: string }> = [];

function boot(passcode?: string) {
  const dir = mkdtempSync(path.join(tmpdir(), "pab-auth-"));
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

test("without a passcode the actions stay open", async () => {
  const url = boot();
  const status = await fetch(`${url}/auth/status`).then((response) => response.json());
  expect(status).toEqual({ required: false, ok: true });
  const bot = await fetch(`${url}/actions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "getBot", args: {} }),
  });
  expect(bot.status).toBe(200);
});

test("a passcode sets an httpOnly cookie and blocks actions until login", async () => {
  const url = boot("correct horse battery");
  const blocked = await fetch(`${url}/actions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "getBot", args: {} }),
  });
  expect(blocked.status).toBe(401);

  const wrong = await fetch(`${url}/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passcode: "nope" }),
  });
  expect(wrong.status).toBe(401);

  const login = await fetch(`${url}/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passcode: "correct horse battery" }),
  });
  expect(login.status).toBe(200);
  const setCookie = login.headers.get("set-cookie") ?? "";
  expect(setCookie.toLowerCase()).toContain("httponly");
  expect(setCookie.toLowerCase()).not.toContain("correct horse");
  const cookie = setCookie.split(";")[0] ?? "";

  const opened = await fetch(`${url}/actions`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ action: "getBot", args: {} }),
  });
  expect(opened.status).toBe(200);
});

test("login attempts are rate limited", async () => {
  const url = boot("s24-owner");
  for (let i = 0; i < 5; i += 1) {
    const response = await fetch(`${url}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ passcode: "wrong" }),
    });
    expect(response.status).toBe(401);
  }
  const locked = await fetch(`${url}/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passcode: "s24-owner" }),
  });
  expect(locked.status).toBe(429);
});

test("home-screen icons are 192 and 512 pngs", () => {
  const root = path.join(import.meta.dir, "../client/public/icons");
  for (const [name, size] of [
    ["icon-192.png", 192],
    ["icon-512.png", 512],
    ["icon-maskable-512.png", 512],
  ] as const) {
    const bytes = readFileSync(path.join(root, name));
    expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(bytes.readUInt32BE(16)).toBe(size);
    expect(bytes.readUInt32BE(20)).toBe(size);
  }
});
