import { lookup } from "node:dns/promises";

const MAX_BYTES = 1_000_000;
const TIMEOUT_MS = 12_000;
const EXCERPT = 4_000;
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export type SearchHit = { title: string; url: string; snippet: string };

export type LookupFn = (host: string) => Promise<string[]>;

const BLOCKED_HOSTS = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "metadata.google",
]);

export function decodeEntities(text: string): string {
  return text
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, digits: string) => {
      const code = Number(digits);
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
    })
    .replace(/\s+/g, " ")
    .trim();
}

export function unwrapDuckLink(href: string): string {
  const trimmed = href.trim();
  if (!trimmed) return "";
  try {
    const url = new URL(trimmed, "https://duckduckgo.com");
    const uddg = url.searchParams.get("uddg");
    if (uddg && /^https?:\/\//i.test(uddg)) return uddg;
    if (url.protocol === "http:" || url.protocol === "https:") return url.toString();
  } catch {
    return "";
  }
  return "";
}

export function parseDuckDuckGoHtml(html: string): SearchHit[] {
  const hits: SearchHit[] = [];
  const linkRe = /<a\b[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const links = [...html.matchAll(linkRe)];
  const snippetRe = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|td|span)>/gi;
  const snippets = [...html.matchAll(snippetRe)].map((match) => decodeEntities(match[1] ?? ""));
  links.forEach((match, index) => {
    const url = unwrapDuckLink(decodeEntities(match[1] ?? ""));
    const title = decodeEntities(match[2] ?? "");
    if (!title || !url) return;
    hits.push({ title, url, snippet: snippets[index] ?? "" });
  });
  return hits.slice(0, 5);
}

export function parseDuckDuckGoLite(html: string): SearchHit[] {
  const hits: SearchHit[] = [];
  const rowRe = /<a\b[^>]*class="[^"]*result-link[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>([\s\S]*?)(?=<a\b[^>]*class="[^"]*result-link|<\/table>|$)/gi;
  for (const match of html.matchAll(rowRe)) {
    const url = unwrapDuckLink(decodeEntities(match[1] ?? ""));
    const title = decodeEntities(match[2] ?? "");
    const snippet = decodeEntities(match[3] ?? "").slice(0, 280);
    if (!title || !url) continue;
    hits.push({ title, url, snippet });
    if (hits.length >= 5) break;
  }
  if (hits.length > 0) return hits;
  const loose = /<a\b[^>]*rel="nofollow"[^>]*href="(https?:[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  for (const match of html.matchAll(loose)) {
    const url = unwrapDuckLink(decodeEntities(match[1] ?? ""));
    const title = decodeEntities(match[2] ?? "");
    if (!title || !url || /duckduckgo\.com/i.test(url)) continue;
    hits.push({ title, url, snippet: "" });
    if (hits.length >= 5) break;
  }
  return hits;
}

export function isBlockedAddress(ip: string): boolean {
  const raw = ip.trim().toLowerCase();
  const v4 = raw.startsWith("::ffff:") ? raw.slice(7) : raw;
  if (v4.includes(".")) {
    const parts = v4.split(".").map((part) => Number(part));
    if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
    const a = parts[0] ?? 0;
    const b = parts[1] ?? 0;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (raw === "::" || raw === "::1") return true;
  if (raw.startsWith("fc") || raw.startsWith("fd") || raw.startsWith("fe80") || raw.startsWith("ff")) return true;
  return false;
}

function blockedHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (!host || BLOCKED_HOSTS.has(host)) return true;
  if (host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return true;
  return false;
}

async function defaultLookup(host: string): Promise<string[]> {
  const records = await lookup(host, { all: true, verbatim: true });
  return records.map((record) => record.address);
}

export async function assertPublicUrl(raw: string, resolve: LookupFn = defaultLookup): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error("That URL isn't valid.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Only http and https pages can be read.");
  if (url.username || url.password) throw new Error("That URL isn't allowed.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (blockedHost(host)) throw new Error("That address isn't public.");
  const literal = isIpLiteral(host);
  if (literal && isBlockedAddress(host)) throw new Error("That address isn't public.");
  const addresses = literal ? [host] : await resolve(url.hostname);
  if (addresses.length === 0 || addresses.some((address) => isBlockedAddress(address))) {
    throw new Error("That address isn't public.");
  }
  return url;
}

function isIpLiteral(host: string): boolean {
  return /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(":");
}

async function readCapped(response: Response, max = MAX_BYTES): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total < max) {
    const step = await reader.read();
    if (step.done) break;
    const value = step.value;
    if (!value) continue;
    total += value.byteLength;
    chunks.push(value);
  }
  await reader.cancel().catch(() => undefined);
  const merged = new Uint8Array(Math.min(total, max));
  let offset = 0;
  for (const chunk of chunks) {
    const slice = chunk.subarray(0, merged.length - offset);
    merged.set(slice, offset);
    offset += slice.byteLength;
    if (offset >= merged.length) break;
  }
  return new TextDecoder().decode(merged);
}

export function extractReadable(html: string): { title: string; excerpt: string } {
  const title = decodeEntities(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "").slice(0, 180);
  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
    .replace(/<[^>]+>/g, " ");
  const excerpt = decodeEntities(stripped).slice(0, EXCERPT);
  return { title, excerpt };
}

async function fetchPublic(raw: string, resolve?: LookupFn): Promise<{ url: string; html: string }> {
  let current = await assertPublicUrl(raw, resolve);
  for (let hop = 0; hop < 4; hop += 1) {
    const response = await fetch(current.toString(), {
      redirect: "manual",
      headers: { accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1", "user-agent": UA },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => undefined);
      if (!location) throw new Error("That page redirected nowhere.");
      current = await assertPublicUrl(new URL(location, current).toString(), resolve);
      continue;
    }
    if (!response.ok) throw new Error(`The page returned ${response.status}.`);
    const type = (response.headers.get("content-type") ?? "").toLowerCase();
    if (type && !/text\/|application\/(json|xhtml|xml)|application\/octet-stream/.test(type)) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error("That URL isn't a text page.");
    }
    const html = await readCapped(response);
    return { url: current.toString(), html };
  }
  throw new Error("That page redirected too many times.");
}

export async function fetchPage(raw: string, resolve?: LookupFn): Promise<{ title: string; url: string; excerpt: string }> {
  const loaded = await fetchPublic(raw, resolve);
  const readable = extractReadable(loaded.html);
  return {
    title: readable.title || loaded.url,
    url: loaded.url,
    excerpt: readable.excerpt || "(No readable text.)",
  };
}

function hitsFromApi(payload: unknown): SearchHit[] {
  if (!payload || typeof payload !== "object") return [];
  const record = payload as {
    web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
    results?: Array<{ title?: string; url?: string; description?: string; snippet?: string }>;
    AbstractText?: string;
    AbstractURL?: string;
    Heading?: string;
    RelatedTopics?: Array<{ Text?: string; FirstURL?: string; Topics?: Array<{ Text?: string; FirstURL?: string }> }>;
  };
  const rows = (record.web?.results ?? record.results ?? []) as Array<{ title?: string; url?: string; description?: string; snippet?: string }>;
  const hits = rows
    .map((row) => ({
      title: (row.title ?? "").trim(),
      url: (row.url ?? "").trim(),
      snippet: (row.description ?? row.snippet ?? "").trim(),
    }))
    .filter((row) => row.title && /^https?:\/\//i.test(row.url))
    .slice(0, 5);
  if (hits.length > 0) return hits;
  const extra: SearchHit[] = [];
  if (record.Heading && record.AbstractURL) {
    extra.push({ title: record.Heading, url: record.AbstractURL, snippet: record.AbstractText ?? "" });
  }
  for (const topic of record.RelatedTopics ?? []) {
    if (topic.Text && topic.FirstURL) extra.push({ title: topic.Text.slice(0, 140), url: topic.FirstURL, snippet: topic.Text });
    for (const nested of topic.Topics ?? []) {
      if (nested.Text && nested.FirstURL) extra.push({ title: nested.Text.slice(0, 140), url: nested.FirstURL, snippet: nested.Text });
    }
  }
  return extra.filter((hit) => /^https?:\/\//i.test(hit.url)).slice(0, 5);
}

async function searchApi(query: string): Promise<SearchHit[]> {
  const key = (process.env.SEARCH_API_KEY ?? "").trim();
  if (!key) return [];
  const endpoint = (process.env.SEARCH_API_URL ?? "").trim() || "https://api.search.brave.com/res/v1/web/search";
  const url = new URL(endpoint);
  url.searchParams.set("q", query);
  const response = await fetch(url, {
    headers: { accept: "application/json", "x-subscription-token": key, authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`status ${response.status}`);
  return hitsFromApi(await response.json());
}

async function searchDuckDuckGo(query: string): Promise<SearchHit[]> {
  const encoded = encodeURIComponent(query);
  const htmlResponse = await fetch(`https://html.duckduckgo.com/html/?q=${encoded}`, {
    headers: { "user-agent": UA, accept: "text/html" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (htmlResponse.ok) {
    const hits = parseDuckDuckGoHtml(await readCapped(htmlResponse, 1_500_000));
    if (hits.length > 0) return hits;
  } else {
    await htmlResponse.body?.cancel().catch(() => undefined);
  }
  const liteResponse = await fetch(`https://lite.duckduckgo.com/lite/?q=${encoded}`, {
    headers: { "user-agent": UA, accept: "text/html" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (liteResponse.ok) {
    const hits = parseDuckDuckGoLite(await readCapped(liteResponse, 1_500_000));
    if (hits.length > 0) return hits;
  } else {
    await liteResponse.body?.cancel().catch(() => undefined);
  }
  const instant = await fetch(`https://api.duckduckgo.com/?q=${encoded}&format=json&no_html=1&skip_disambig=1`, {
    headers: { accept: "application/json", "user-agent": UA },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!instant.ok) return [];
  return hitsFromApi(await instant.json());
}

export async function webSearch(query: string): Promise<{ query: string; results: SearchHit[] }> {
  const clean = query.trim().slice(0, 300);
  if (!clean) return { query: "", results: [] };
  if ((process.env.SEARCH_API_KEY ?? "").trim()) {
    try {
      const results = await searchApi(clean);
      if (results.length > 0) return { query: clean, results };
    } catch (error) {
      console.error(`Search API failed (${error instanceof Error ? error.name : "Error"})`);
    }
  }
  try {
    return { query: clean, results: await searchDuckDuckGo(clean) };
  } catch (error) {
    console.error(`Web search failed (${error instanceof Error ? error.name : "Error"})`);
    return { query: clean, results: [] };
  }
}
