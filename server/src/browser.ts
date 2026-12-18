import { mkdir } from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";

type LocatorLike = {
  first(): LocatorLike;
  click(opts?: { timeout?: number }): Promise<void>;
  fill(text: string, opts?: { timeout?: number }): Promise<void>;
};

type PageLike = {
  goto(url: string, opts?: { timeout?: number; waitUntil?: "domcontentloaded" | "load" }): Promise<unknown>;
  click(selector: string, opts?: { timeout?: number }): Promise<void>;
  fill(selector: string, text: string, opts?: { timeout?: number }): Promise<void>;
  title(): Promise<string>;
  url(): string;
  innerText(selector: string, opts?: { timeout?: number }): Promise<string>;
  screenshot(opts?: { type?: "png" }): Promise<Uint8Array>;
  getByText(text: string, opts?: { exact?: boolean }): LocatorLike;
  locator(selector: string): LocatorLike;
  isClosed(): boolean;
};

type BrowserLike = {
  newPage(): Promise<PageLike>;
  close(): Promise<void>;
};

type PlaywrightModule = {
  chromium: {
    launch(opts?: { headless?: boolean; args?: string[] }): Promise<BrowserLike>;
  };
};

let browser: BrowserLike | null = null;
let page: PageLike | null = null;

export function browserEnabled(): boolean {
  return /^(1|true|yes|on)$/i.test(process.env.BROWSER_ENABLED ?? "");
}

async function loadChromium(): Promise<PlaywrightModule["chromium"]> {
  const specifier = "playwright";
  const importer = new Function("specifier", "return import(specifier)") as (name: string) => Promise<PlaywrightModule>;
  try {
    const loaded = await importer(specifier);
    return loaded.chromium;
  } catch {
    throw new Error("Playwright isn't installed. Rebuild with INSTALL_BROWSER=1 or Dockerfile.browser.");
  }
}

async function session(): Promise<PageLike> {
  if (!browserEnabled()) throw new Error("Browser control is off. Set BROWSER_ENABLED=true on a host with enough memory.");
  if (page && !page.isClosed()) return page;
  const chromium = await loadChromium();
  browser = await chromium.launch({
    headless: true,
    args: ["--disable-dev-shm-usage", "--no-sandbox", "--disable-gpu"],
  });
  page = await browser.newPage();
  return page;
}

export async function shutdownBrowser(): Promise<void> {
  const current = browser;
  browser = null;
  page = null;
  if (current) await current.close().catch(() => undefined);
}

function looksLikeSelector(value: string): boolean {
  return /^[#.[\]a-zA-Z*]/.test(value) && !/\s{2,}/.test(value);
}

export async function browserOpen(rawUrl: string): Promise<{ title: string; url: string; excerpt: string }> {
  const url = new URL(rawUrl.trim());
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Only http and https pages can be opened.");
  const tab = await session();
  await tab.goto(url.toString(), { timeout: 20_000, waitUntil: "domcontentloaded" });
  const title = await tab.title();
  let excerpt = "";
  try {
    excerpt = (await tab.innerText("body", { timeout: 5_000 })).replace(/\s+/g, " ").trim().slice(0, 2000);
  } catch {
    excerpt = "";
  }
  return { title, url: tab.url(), excerpt };
}

export async function browserClick(target: string): Promise<{ clicked: string; url: string }> {
  const tab = await session();
  const value = target.trim().slice(0, 300);
  if (!value) throw new Error("Say what to click.");
  if (looksLikeSelector(value)) {
    try {
      await tab.click(value, { timeout: 5_000 });
      return { clicked: value, url: tab.url() };
    } catch {
      /* fall through to visible text */
    }
  }
  await tab.getByText(value, { exact: false }).first().click({ timeout: 5_000 });
  return { clicked: value, url: tab.url() };
}

export async function browserType(selector: string, text: string): Promise<{ typed: true; url: string }> {
  const tab = await session();
  const field = selector.trim().slice(0, 300);
  if (!field) throw new Error("Say which field to type into.");
  await tab.locator(field).first().fill(text.slice(0, 2000), { timeout: 5_000 });
  return { typed: true, url: tab.url() };
}

export async function browserRead(): Promise<{ title: string; url: string; excerpt: string }> {
  const tab = await session();
  const title = await tab.title();
  const excerpt = (await tab.innerText("body", { timeout: 5_000 })).replace(/\s+/g, " ").trim().slice(0, 4000);
  return { title, url: tab.url(), excerpt };
}

export async function browserScreenshot(dataDir: string): Promise<{ image: string; url: string }> {
  const tab = await session();
  const bytes = await tab.screenshot({ type: "png" });
  const id = randomBytes(8).toString("hex");
  const dir = path.join(dataDir, "screenshots");
  await mkdir(dir, { recursive: true });
  await Bun.write(path.join(dir, `${id}.png`), bytes);
  return { image: `/api/media/screenshots/${id}.png`, url: tab.url() };
}
