import { z } from "zod";

const STOP = new Set([
  "the", "and", "for", "you", "your", "yours", "what", "when", "where", "who",
  "how", "why", "did", "does", "can", "could", "would", "should", "tell",
  "about", "with", "that", "this", "have", "has", "are", "was", "were", "will",
  "just", "like", "from", "into", "than", "then", "them", "they", "its",
]);

function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 3 && !STOP.has(word));
}

function overlap(query: string[], text: string): number {
  const words = new Set(tokens(text));
  let score = 0;
  for (const token of query) if (words.has(token)) score += 1;
  return score;
}

function llmEnabled(): boolean {
  return /^(1|true|yes|on)$/i.test(process.env.LLM_ENABLED ?? "") && Boolean(process.env.LLM_API_KEY);
}

export function llmSettings(): { key: string; model: string; base: string } | null {
  if (!llmEnabled()) return null;
  const key = process.env.LLM_API_KEY ?? "";
  const model = process.env.LLM_MODEL?.trim() || "gpt-4o-mini";
  const base = (process.env.LLM_BASE_URL?.trim() || "https://api.openai.com/v1").replace(/\/$/, "");
  try {
    const url = new URL(base);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  } catch {
    return null;
  }
  return { key, model, base };
}

function section(system: string, heading: string): string[] {
  const start = system.indexOf(heading);
  if (start < 0) return [];
  const rest = system.slice(start + heading.length);
  const end = rest.search(/\n\n[A-Z]/);
  const block = end >= 0 ? rest.slice(0, end) : rest;
  return block
    .split("\n")
    .map((line) => line.replace(/^- /, "").trim())
    .filter((line) => line.length > 0 && !line.startsWith("Owner:"));
}

function examples(system: string): Array<{ question: string; answer: string }> {
  const block = system.split("Example conversations your owner taught you")[1] ?? "";
  const body = block.split("\n\n")[0] ?? "";
  const pairs: Array<{ question: string; answer: string }> = [];
  const re = /Owner: ([^\n]+)\n[^:]+: ([^\n]+)/g;
  for (const match of body.matchAll(re)) {
    const question = match[1];
    const answer = match[2];
    if (question && answer) pairs.push({ question, answer });
  }
  return pairs;
}

function ownerMessage(prompt: string): string {
  const matches = [...prompt.matchAll(/^Owner: (.*)$/gm)];
  const last = matches.at(-1)?.[1];
  return (last ?? prompt).trim();
}

function botName(system: string): string {
  return /^You are ([^,]+),/.exec(system)?.[1] ?? "I";
}

function localReply(system: string, prompt: string): { reply: string; followUps: string[]; fileOps: [] } {
  const message = ownerMessage(prompt);
  const query = tokens(message);
  const name = botName(system);
  const taught = [...section(system, "Knowledge your owner taught you"), ...section(system, "Long-term memory")];
  let bestExample: { question: string; answer: string } | null = null;
  let bestExampleScore = 0;
  for (const example of examples(system)) {
    const score = overlap(query, example.question);
    if (score > bestExampleScore) {
      bestExample = example;
      bestExampleScore = score;
    }
  }
  const questionTokens = bestExample ? tokens(bestExample.question) : [];
  if (bestExample && bestExampleScore > 0 && bestExampleScore >= Math.min(2, Math.max(questionTokens.length, 1))) {
    return { reply: bestExample.answer, followUps: ["What else should I know?", "Want me to remember that?"], fileOps: [] };
  }
  const ranked = taught
    .map((text) => ({ text, score: overlap(query, text) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score);
  const howTo = /how (?:do|can|should) i\b/i.test(message);
  if (howTo) {
    const blocks = [...system.matchAll(/Learned task: [\s\S]*?(?=\n- |\n\n|$)/g)].map((match) => match[0].trim());
    const task = blocks
      .map((text) => ({ text, score: overlap(query, text) }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score)[0];
    if (task) {
      return {
        reply: `Here's how. ${task.text}`,
        followUps: ["Walk me through the next step", "What else have I taught you?"],
        fileOps: [],
      };
    }
  }
  const top = ranked.slice(0, 2);
  if (top.length > 0) {
    return {
      reply: top.map((item) => item.text).join(" "),
      followUps: ["Tell me more about that", "What else have I taught you?"],
      fileOps: [],
    };
  }
  if (/^(hi|hello|hey|yo|good morning|good evening)\b/i.test(message)) {
    return {
      reply: `Hey. I'm ${name}. I only know what you've taught me — add notes in Train and I'll use them.`,
      followUps: ["What do you know so far?"],
      fileOps: [],
    };
  }
  return {
    reply: "I don't have that in what you've taught me yet. Add it in Train or Memory and ask again. I won't guess.",
    followUps: ["What have I taught you so far?"],
    fileOps: [],
  };
}

function localFacts(prompt: string): { facts: string[] } {
  const said = /The owner just said: "([\s\S]*?)"/.exec(prompt)?.[1] ?? "";
  const facts: string[] = [];
  const name = /(?:my name is|i am called|call me)\s+([A-Za-z][A-Za-z .'-]{0,40})/i.exec(said);
  if (name?.[1]) facts.push(`The owner's name is ${name[1].trim().replace(/[.?!]+$/, "")}.`);
  const remember = /(?:please remember that|remember that|remember:)\s+(.{4,240})/i.exec(said);
  if (remember?.[1]) {
    const fact = remember[1].trim().replace(/[.?!]+$/, "");
    facts.push(fact.endsWith(".") ? fact : `${fact}.`);
  }
  return { facts: facts.slice(0, 3) };
}

async function callModel(system: string, prompt: string, timeoutSecs: number): Promise<unknown> {
  const settings = llmSettings();
  if (!settings) throw new Error("LLM_BASE_URL must be http or https");
  const response = await fetch(`${settings.base}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${settings.key}` },
    body: JSON.stringify({
      model: settings.model,
      temperature: 0.2,
      messages: [
        {
          role: "system",
          content: `${system}\n\nReply with one JSON object and no markdown. Use only the training, memory, and files in this prompt. If they do not contain the answer, say you do not know.`,
        },
        { role: "user", content: prompt },
      ],
    }),
    signal: AbortSignal.timeout(Math.min(timeoutSecs, 60) * 1000),
  });
  if (!response.ok) throw new Error(`status ${response.status}`);
  const payload = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
  const text = payload.choices?.[0]?.message?.content ?? "";
  const json = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  return JSON.parse(json) as unknown;
}

export function completeLocal<T>(prompt: string, opts: { system?: string; schema: z.ZodType<T> }): T {
  const system = opts.system ?? "";
  const probe = opts.schema.safeParse({ facts: [] });
  const wantsFacts = probe.success && !("reply" in ((probe.data as object) ?? {}));
  if (wantsFacts && opts.schema.safeParse({ facts: [] }).success) {
    const facts = localFacts(prompt);
    const parsed = opts.schema.safeParse(facts);
    if (parsed.success) return parsed.data;
  }
  const reply = localReply(system, prompt);
  const parsed = opts.schema.safeParse(reply);
  if (parsed.success) return parsed.data;
  throw new Error("I couldn't shape a reply from your training.");
}

export async function complete<T>(
  prompt: string,
  opts: { system?: string; schema: z.ZodType<T>; timeout_secs?: number },
): Promise<T> {
  const system = opts.system ?? "";
  if (llmEnabled()) {
    try {
      const raw = await callModel(system, prompt, opts.timeout_secs ?? 60);
      const parsed = opts.schema.safeParse(raw);
      if (parsed.success) return parsed.data;
    } catch (error) {
      console.error(`LLM request failed (${error instanceof Error ? error.name : "Error"})`);
    }
  }
  return completeLocal(prompt, { system, schema: opts.schema });
}
