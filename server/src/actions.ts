// Actions for the Personal Agent Bot — an advanced, user-trained personal agent.
//
//   - bot_profile: identity (name, avatar, color, personality, tone, custom
//     instructions, greeting) + a toggle for learning from conversations.
//   - training_notes / examples: the knowledge base. On each chat the server
//     ranks them by relevance to the message, feeds the best matches to the
//     model, and records exactly which items were used on the reply (`refs`).
//   - memories: long-term memory. After each exchange the model extracts
//     durable facts about the owner and saves them (deduplicated); the user
//     can view, edit, add, and delete them.
//   - threads / messages: multiple saved chat threads.

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { Privileged } from "@space/privileged";
import { asc, desc, eq, isNull } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { runAgentTurn } from "./agent";
import { cueShape, draftLearnedTask, frameShape, taskNote } from "./learned";
import { getDataDir } from "./runtime";
import * as schema from "./schema";

const DEFAULT_PROFILE = {
  id: 1,
  name: "My Bot",
  avatar: "🤖",
  color: "#a3e635",
  personality: "",
  style: "friendly",
  instructions: "",
  greeting: "",
  learnEnabled: 1,
};

const activityShape = z.object({
  tool: z.string(),
  label: z.string(),
  detail: z.string().optional(),
  image: z.string().optional(),
});

function parseActivity(raw: string | null): z.infer<typeof activityShape>[] {
  if (!raw) return [];
  try {
    const parsed = z.array(activityShape).safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

const profileShape = z.object({
  name: z.string(),
  avatar: z.string(),
  color: z.string(),
  personality: z.string(),
  style: z.string(),
  instructions: z.string(),
  greeting: z.string(),
  learnEnabled: z.boolean(),
});

type ProfileRow = typeof schema.botProfile.$inferSelect;

function toProfile(row: ProfileRow) {
  return {
    name: row.name,
    avatar: row.avatar,
    color: row.color,
    personality: row.personality,
    style: row.style,
    instructions: row.instructions,
    greeting: row.greeting,
    learnEnabled: row.learnEnabled === 1,
  };
}

async function loadProfile(ctx: Ctx): Promise<ProfileRow> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.botProfile)
    .where(eq(schema.botProfile.id, 1))
    .limit(1);
  const existing = rows[0];
  if (existing) return existing;
  const inserted = await db
    .insert(schema.botProfile)
    .values({ ...DEFAULT_PROFILE })
    .returning();
  const created = inserted[0];
  if (!created) throw new Error("Could not create the bot profile.");
  return created;
}

/** Makes sure at least one thread exists and adopts any orphan messages. */
async function ensureThread(ctx: Ctx): Promise<number> {
  const db = ctx.db<typeof schema>();
  const existing = await db
    .select()
    .from(schema.threads)
    .orderBy(asc(schema.threads.id))
    .limit(1);
  const first = existing[0];
  if (first) {
    await db
      .update(schema.messages)
      .set({ threadId: first.id })
      .where(isNull(schema.messages.threadId));
    return first.id;
  }
  const inserted = await db
    .insert(schema.threads)
    .values({ title: "First chat" })
    .returning({ id: schema.threads.id });
  const row = inserted[0];
  if (!row) throw new Error("Could not create a chat thread.");
  await db
    .update(schema.messages)
    .set({ threadId: row.id })
    .where(isNull(schema.messages.threadId));
  return row.id;
}

/* ------------------------- relevance ranking ------------------------- */

const STOPWORDS = new Set([
  "the", "and", "for", "you", "your", "yours", "what", "when", "where", "who",
  "how", "why", "did", "does", "can", "could", "would", "should", "tell",
  "about", "with", "that", "this", "have", "has", "are", "was", "were", "will",
  "just", "like", "from", "into", "than", "then", "them", "they", "its", "it",
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w));
}

function relevance(queryTokens: Set<string>, text: string): number {
  const words = new Set(tokenize(text));
  let score = 0;
  for (const t of queryTokens) if (words.has(t)) score += 1;
  return score;
}

type RefItem = { kind: "note" | "example" | "memory"; id: number; label: string };
const refShape = z.object({
  kind: z.enum(["note", "example", "memory"]),
  id: z.number(),
  label: z.string(),
});

function parseSteps(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((step): step is string => typeof step === "string");
  } catch {
    return [];
  }
}

function parseFrames(raw: string): Array<{ at: number; image: string }> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const frame = item as { at?: unknown; image?: unknown };
      if (typeof frame.at !== "number" || typeof frame.image !== "string") return [];
      return [{ at: frame.at, image: frame.image }];
    });
  } catch {
    return [];
  }
}

function parseRefs(raw: string | null): RefItem[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (r): r is RefItem =>
        typeof r === "object" &&
        r !== null &&
        "kind" in r &&
        "id" in r &&
        "label" in r,
    );
  } catch {
    return [];
  }
}

/* --------------------------- virtual computer --------------------------- */

function sanitizeFileName(raw: string): string | null {
  const name = raw.trim().replace(/[\\/]+/g, "-").replace(/\s+/g, " ");
  if (!name || name === "." || name === ".." || name.length > 120) return null;
  return name;
}

type VcFileRow = typeof schema.vcFiles.$inferSelect;

async function findFileByName(ctx: Ctx, name: string): Promise<VcFileRow | undefined> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.vcFiles)
    .where(eq(schema.vcFiles.name, name))
    .limit(1);
  return rows[0];
}

async function upsertFile(
  ctx: Ctx,
  name: string,
  content: string,
  source: "user" | "bot" | "terminal",
  append: boolean,
): Promise<void> {
  const db = ctx.db<typeof schema>();
  const existing = await findFileByName(ctx, name);
  if (existing) {
    await db
      .update(schema.vcFiles)
      .set({
        content: append ? existing.content + content : content,
        source,
        updatedAt: new Date(),
      })
      .where(eq(schema.vcFiles.id, existing.id));
  } else {
    await db.insert(schema.vcFiles).values({ name, content, source });
  }
}

const TERMINAL_HELP = [
  "Commands:",
  "  ls                list files",
  "  cat <file>        show a file",
  "  echo <text> > <file>    write text to a file",
  "  echo <text> >> <file>   add text to a file",
  "  touch <file>      create an empty file",
  "  rm <file>         delete a file",
  "  mv <old> <new>    rename a file",
  "  history           past commands",
  "  date              current date and time",
  "  pwd               current folder",
  "  whoami            who you are talking to",
  "  help              this list",
].join("\n");

async function runTerminal(ctx: Ctx, raw: string, botName: string): Promise<string> {
  const db = ctx.db<typeof schema>();
  const cmd = raw.trim();
  const finish = async (output: string): Promise<string> => {
    await db.insert(schema.vcHistory).values({ command: cmd, output });
    return output;
  };
  if (!cmd) return finish("");

  const echoMatch = /^echo\s+([\s\S]*?)\s*(>>?)\s*(\S+)\s*$/.exec(cmd);
  if (echoMatch) {
    const text = (echoMatch[1] ?? "").replace(/^["']|["']$/g, "");
    const name = sanitizeFileName(echoMatch[3] ?? "");
    if (!name) return finish("echo: bad file name");
    await upsertFile(ctx, name, text + "\n", "terminal", echoMatch[2] === ">>");
    return finish("");
  }

  const parts = cmd.split(/\s+/);
  const verb = (parts[0] ?? "").toLowerCase();
  const arg = parts.slice(1).join(" ");

  switch (verb) {
    case "help":
      return finish(TERMINAL_HELP);
    case "ls": {
      const files = await db.select().from(schema.vcFiles).orderBy(asc(schema.vcFiles.name));
      if (files.length === 0) return finish("(no files yet)");
      return finish(
        files.map((f) => `${f.name}  (${f.content.length} chars)`).join("\n"),
      );
    }
    case "cat": {
      if (!arg) return finish("cat: give me a file name");
      const f = await findFileByName(ctx, arg);
      return finish(f ? f.content || "(empty file)" : `cat: ${arg}: no such file`);
    }
    case "touch": {
      const name = sanitizeFileName(arg);
      if (!name) return finish("touch: bad file name");
      const existing = await findFileByName(ctx, name);
      if (!existing) await db.insert(schema.vcFiles).values({ name, content: "", source: "terminal" });
      return finish("");
    }
    case "rm": {
      const f = await findFileByName(ctx, arg);
      if (!f) return finish(`rm: ${arg}: no such file`);
      await db.delete(schema.vcFiles).where(eq(schema.vcFiles.id, f.id));
      return finish("");
    }
    case "mv": {
      const [oldName, newRaw] = [parts[1] ?? "", parts.slice(2).join(" ")];
      const newName = sanitizeFileName(newRaw);
      const f = await findFileByName(ctx, oldName);
      if (!f) return finish(`mv: ${oldName}: no such file`);
      if (!newName) return finish("mv: bad new name");
      await db
        .update(schema.vcFiles)
        .set({ name: newName, updatedAt: new Date() })
        .where(eq(schema.vcFiles.id, f.id));
      return finish("");
    }
    case "history": {
      const rows = await db
        .select()
        .from(schema.vcHistory)
        .orderBy(desc(schema.vcHistory.id))
        .limit(30);
      const lines = rows.reverse().map((r, i) => `${i + 1}  ${r.command}`);
      return finish(lines.length > 0 ? lines.join("\n") : "(no history yet)");
    }
    case "date":
      return finish(new Date().toString());
    case "pwd":
      return finish("/home/bot");
    case "whoami":
      return finish(botName);
    case "clear":
      return finish("__CLEAR__");
    default:
      return finish(`${verb}: command not found — type 'help'`);
  }
}

const okResponse = z.object({ ok: z.literal(true) });
const done = async (): Promise<z.infer<typeof okResponse>> => ({ ok: true });

export const Actions = {
  getBot: defineAction({
    description:
      "Returns the bot's profile plus counts of training notes, examples, memories, threads, and messages.",
    request: z.object({}),
    response: z.object({
      profile: profileShape,
      noteCount: z.number(),
      exampleCount: z.number(),
      memoryCount: z.number(),
      threadCount: z.number(),
      messageCount: z.number(),
      fileCount: z.number(),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const profile = await loadProfile(ctx);
      await ensureThread(ctx);
      const notes = await db.select({ id: schema.trainingNotes.id }).from(schema.trainingNotes);
      const exs = await db.select({ id: schema.examples.id }).from(schema.examples);
      const mems = await db.select({ id: schema.memories.id }).from(schema.memories);
      const ths = await db.select({ id: schema.threads.id }).from(schema.threads);
      const msgs = await db.select({ id: schema.messages.id }).from(schema.messages);
      const files = await db.select({ id: schema.vcFiles.id }).from(schema.vcFiles);
      return {
        profile: toProfile(profile),
        noteCount: notes.length,
        exampleCount: exs.length,
        memoryCount: mems.length,
        threadCount: ths.length,
        messageCount: msgs.length,
        fileCount: files.length,
      };
    },
  }),

  updateProfile: defineAction({
    description:
      "Saves the bot's name, avatar, color, personality, tone, custom instructions, and greeting.",
    request: z.object({
      name: z.string().trim().min(1, "Give your bot a name.").max(40),
      avatar: z.string().trim().min(1).max(8),
      color: z.string().trim().min(1).max(16),
      personality: z.string().trim().max(2000),
      style: z.enum(["friendly", "funny", "serious", "chill", "smart", "custom"]),
      instructions: z.string().trim().max(2000),
      greeting: z.string().trim().max(300),
    }),
    response: z.object({ profile: profileShape }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await loadProfile(ctx);
      const updated = await db
        .update(schema.botProfile)
        .set({
          name: args.name,
          avatar: args.avatar,
          color: args.color,
          personality: args.personality,
          style: args.style,
          instructions: args.instructions,
          greeting: args.greeting,
          updatedAt: new Date(),
        })
        .where(eq(schema.botProfile.id, 1))
        .returning();
      const row = updated[0];
      if (!row) throw new Error("Could not save the bot profile.");
      ctx.invalidateQueries();
      return { profile: toProfile(row) };
    },
  }),

  setLearnEnabled: defineAction({
    description: "Turns learning-from-conversations (long-term memory) on or off.",
    request: z.object({ enabled: z.boolean() }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db<typeof schema>();
      await loadProfile(ctx);
      await db
        .update(schema.botProfile)
        .set({ learnEnabled: args.enabled ? 1 : 0, updatedAt: new Date() })
        .where(eq(schema.botProfile.id, 1));
      ctx.invalidateQueries();
      return done();
    },
  }),

  /* ------------------------------ threads ------------------------------ */

  listThreads: defineAction({
    description: "Lists saved chat threads, most recently active first, optionally filtered by a search query.",
    request: z.object({ query: z.string().trim().max(200).default("") }),
    response: z.object({
      threads: z.array(
        z.object({
          id: z.number(),
          title: z.string(),
          preview: z.string(),
          messageCount: z.number(),
          updated_at: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await ensureThread(ctx);
      const ths = await db
        .select()
        .from(schema.threads)
        .orderBy(desc(schema.threads.updatedAt));
      const allMsgs = await db
        .select({
          id: schema.messages.id,
          threadId: schema.messages.threadId,
          content: schema.messages.content,
        })
        .from(schema.messages)
        .orderBy(asc(schema.messages.id));
      const byThread = new Map<number, { count: number; last: string; contents: string[] }>();
      for (const m of allMsgs) {
        if (m.threadId == null) continue;
        const entry = byThread.get(m.threadId) ?? { count: 0, last: "", contents: [] };
        entry.count += 1;
        entry.last = m.content;
        entry.contents.push(m.content.toLowerCase());
        byThread.set(m.threadId, entry);
      }
      const q = args.query.toLowerCase();
      return {
        threads: ths
          .map((t) => {
            const info = byThread.get(t.id) ?? { count: 0, last: "", contents: [] as string[] };
            return {
              id: t.id,
              title: t.title,
              preview: info.last.slice(0, 90),
              messageCount: info.count,
              updated_at: t.updatedAt.toISOString(),
              haystack: `${t.title.toLowerCase()}\n${info.contents.join("\n")}`,
            };
          })
          .filter((t) => q === "" || t.haystack.includes(q))
          .map(({ haystack: _h, ...rest }) => rest),
      };
    },
  }),

  createThread: defineAction({
    description: "Creates a new empty chat thread and returns its id.",
    request: z.object({ title: z.string().trim().max(80).default("New chat") }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const inserted = await db
        .insert(schema.threads)
        .values({ title: args.title || "New chat" })
        .returning({ id: schema.threads.id });
      const row = inserted[0];
      if (!row) throw new Error("Could not create a new chat.");
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  renameThread: defineAction({
    description: "Renames a saved chat thread.",
    request: z.object({
      id: z.number().int().positive(),
      title: z.string().trim().min(1, "Give the chat a name.").max(80),
    }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.threads)
        .set({ title: args.title, updatedAt: new Date() })
        .where(eq(schema.threads.id, args.id));
      ctx.invalidateQueries();
      return done();
    },
  }),

  deleteThread: defineAction({
    description: "Deletes a chat thread and all of its messages.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db<typeof schema>();
      await db.batch([
        db.delete(schema.messages).where(eq(schema.messages.threadId, args.id)),
        db.delete(schema.threads).where(eq(schema.threads.id, args.id)),
      ]);
      await ensureThread(ctx);
      ctx.invalidateQueries();
      return done();
    },
  }),

  /* ----------------------------- knowledge ----------------------------- */

  listTraining: defineAction({
    description: "Lists the knowledge base (notes and Q&A examples), optionally filtered by a search query.",
    request: z.object({ query: z.string().trim().max(200).default("") }),
    response: z.object({
      notes: z.array(
        z.object({ id: z.number(), content: z.string(), created_at: z.string() }),
      ),
      examples: z.array(
        z.object({
          id: z.number(),
          question: z.string(),
          answer: z.string(),
          created_at: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const q = args.query.toLowerCase();
      const linked = await db.select({ noteId: schema.learnedTasks.noteId }).from(schema.learnedTasks);
      const hidden = new Set(linked.map((row) => row.noteId).filter((id): id is number => id != null));
      const notes = await db
        .select()
        .from(schema.trainingNotes)
        .orderBy(desc(schema.trainingNotes.id));
      const exs = await db
        .select()
        .from(schema.examples)
        .orderBy(desc(schema.examples.id));
      return {
        notes: notes
          .filter((n) => !hidden.has(n.id))
          .filter((n) => q === "" || n.content.toLowerCase().includes(q))
          .map((n) => ({ id: n.id, content: n.content, created_at: n.createdAt.toISOString() })),
        examples: exs
          .filter(
            (e) =>
              q === "" ||
              e.question.toLowerCase().includes(q) ||
              e.answer.toLowerCase().includes(q),
          )
          .map((e) => ({
            id: e.id,
            question: e.question,
            answer: e.answer,
            created_at: e.createdAt.toISOString(),
          })),
      };
    },
  }),

  addNote: defineAction({
    description: "Teaches the bot one fact or instruction as a knowledge-base note.",
    request: z.object({
      content: z.string().trim().min(1, "Write something to teach your bot.").max(2000),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const inserted = await db
        .insert(schema.trainingNotes)
        .values({ content: args.content })
        .returning({ id: schema.trainingNotes.id });
      const row = inserted[0];
      if (!row) throw new Error("Could not save that teaching.");
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  updateNote: defineAction({
    description: "Edits the text of an existing knowledge-base note.",
    request: z.object({
      id: z.number().int().positive(),
      content: z.string().trim().min(1, "The note can't be empty.").max(2000),
    }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.trainingNotes)
        .set({ content: args.content })
        .where(eq(schema.trainingNotes.id, args.id));
      ctx.invalidateQueries();
      return done();
    },
  }),

  deleteNote: defineAction({
    description: "Removes one knowledge-base note so the bot forgets it.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.trainingNotes).where(eq(schema.trainingNotes.id, args.id));
      ctx.invalidateQueries();
      return done();
    },
  }),

  importNotes: defineAction({
    description: "Imports a batch of text chunks (e.g. from an uploaded file) as knowledge-base notes.",
    request: z.object({
      texts: z.array(z.string().trim().min(1).max(2000)).min(1).max(100),
    }),
    response: z.object({ added: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const statements: BatchItem<"sqlite">[] = args.texts.map((t) =>
        db.insert(schema.trainingNotes).values({ content: t }),
      );
      const [first, ...rest] = statements;
      if (first) await db.batch([first, ...rest]);
      ctx.invalidateQueries();
      return { added: args.texts.length };
    },
  }),

  addExample: defineAction({
    description: "Teaches the bot with a question and the answer it should give.",
    request: z.object({
      question: z.string().trim().min(1, "Write the question.").max(500),
      answer: z.string().trim().min(1, "Write the answer your bot should give.").max(1000),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const inserted = await db
        .insert(schema.examples)
        .values({ question: args.question, answer: args.answer })
        .returning({ id: schema.examples.id });
      const row = inserted[0];
      if (!row) throw new Error("Could not save that example.");
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  updateExample: defineAction({
    description: "Edits an existing Q&A example in the knowledge base.",
    request: z.object({
      id: z.number().int().positive(),
      question: z.string().trim().min(1, "Write the question.").max(500),
      answer: z.string().trim().min(1, "Write the answer your bot should give.").max(1000),
    }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.examples)
        .set({ question: args.question, answer: args.answer })
        .where(eq(schema.examples.id, args.id));
      ctx.invalidateQueries();
      return done();
    },
  }),

  deleteExample: defineAction({
    description: "Removes one Q&A example from the knowledge base.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.examples).where(eq(schema.examples.id, args.id));
      ctx.invalidateQueries();
      return done();
    },
  }),

  /* ------------------------------ memories ----------------------------- */

  listMemories: defineAction({
    description: "Lists the bot's long-term memories, newest first, optionally filtered by a search query.",
    request: z.object({ query: z.string().trim().max(200).default("") }),
    response: z.object({
      memories: z.array(
        z.object({
          id: z.number(),
          content: z.string(),
          source: z.enum(["chat", "manual"]),
          created_at: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const q = args.query.toLowerCase();
      const rows = await db
        .select()
        .from(schema.memories)
        .orderBy(desc(schema.memories.id));
      return {
        memories: rows
          .filter((m) => q === "" || m.content.toLowerCase().includes(q))
          .map((m) => ({
            id: m.id,
            content: m.content,
            source: m.source,
            created_at: m.createdAt.toISOString(),
          })),
      };
    },
  }),

  addMemory: defineAction({
    description: "Adds a long-term memory by hand.",
    request: z.object({
      content: z.string().trim().min(1, "Write the memory first.").max(500),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const inserted = await db
        .insert(schema.memories)
        .values({ content: args.content, source: "manual" })
        .returning({ id: schema.memories.id });
      const row = inserted[0];
      if (!row) throw new Error("Could not save that memory.");
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  updateMemory: defineAction({
    description: "Edits the text of an existing long-term memory.",
    request: z.object({
      id: z.number().int().positive(),
      content: z.string().trim().min(1, "The memory can't be empty.").max(500),
    }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.memories)
        .set({ content: args.content })
        .where(eq(schema.memories.id, args.id));
      ctx.invalidateQueries();
      return done();
    },
  }),

  deleteMemory: defineAction({
    description: "Deletes one long-term memory.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.memories).where(eq(schema.memories.id, args.id));
      ctx.invalidateQueries();
      return done();
    },
  }),

  clearMemories: defineAction({
    description: "Deletes all long-term memories (knowledge base and chats are kept).",
    request: z.object({}),
    response: okResponse,
    handler: async (ctx): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.memories);
      ctx.invalidateQueries();
      return done();
    },
  }),

  /* ------------------------------- chat -------------------------------- */

  listMessages: defineAction({
    description: "Lists the messages of one chat thread, oldest first, including which training/memory items each bot reply used.",
    request: z.object({
      threadId: z.number().int().positive(),
      limit: z.number().int().positive().max(300).default(150),
    }),
    response: z.object({
      messages: z.array(
        z.object({
          id: z.number(),
          role: z.enum(["user", "bot"]),
          content: z.string(),
          refs: z.array(refShape),
          activity: z.array(activityShape),
          created_at: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.messages)
        .where(eq(schema.messages.threadId, args.threadId))
        .orderBy(desc(schema.messages.id))
        .limit(args.limit);
      return {
        messages: rows.reverse().map((m) => ({
          id: m.id,
          role: m.role,
          content: m.content,
          refs: parseRefs(m.refs),
          activity: parseActivity(m.activity),
          created_at: m.createdAt.toISOString(),
        })),
      };
    },
  }),

  chat: defineAction({
    description:
      "Sends a message to the bot in a thread; the reply is generated from the bot's personality, custom instructions, most relevant knowledge and memories, plus follow-up suggestions. New facts about the owner are learned into long-term memory when learning is on.",
    request: z.object({
      threadId: z.number().int().positive(),
      message: z.string().trim().min(1, "Type a message first.").max(2000),
    }),
    response: z.object({
      userMessage: z.object({ id: z.number(), content: z.string() }),
      botMessage: z.object({
        id: z.number(),
        content: z.string(),
        refs: z.array(refShape),
        activity: z.array(activityShape),
      }),
      followUps: z.array(z.string()),
      learned: z.array(z.string()),
      filesChanged: z.array(z.object({ op: z.string(), name: z.string() })),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const profile = await loadProfile(ctx);

      const threadRows = await db
        .select()
        .from(schema.threads)
        .where(eq(schema.threads.id, args.threadId))
        .limit(1);
      const thread = threadRows[0];
      if (!thread) throw new Error("That chat thread no longer exists.");

      const userInsert = await db
        .insert(schema.messages)
        .values({ role: "user", content: args.message, threadId: args.threadId })
        .returning({ id: schema.messages.id });
      const userRow = userInsert[0];
      if (!userRow) throw new Error("Could not save your message.");

      // Rank the knowledge base + memory by relevance to this message.
      const queryTokens = new Set(tokenize(args.message));
      const allNotes = await db.select().from(schema.trainingNotes).orderBy(desc(schema.trainingNotes.id));
      const allExamples = await db.select().from(schema.examples).orderBy(desc(schema.examples.id));
      const allMemories = await db.select().from(schema.memories).orderBy(desc(schema.memories.id));

      const rank = <T extends { id: number }>(items: T[], textOf: (i: T) => string, cap: number) =>
        items
          .map((item) => ({ item, score: relevance(queryTokens, textOf(item)) }))
          .filter((r) => r.score > 0)
          .sort((a, b) => b.score - a.score || b.item.id - a.item.id)
          .slice(0, cap)
          .map((r) => r.item);

      const usedNotes = rank(allNotes, (n) => n.content, 8);
      const usedExamples = rank(allExamples, (e) => `${e.question} ${e.answer}`, 4);
      const usedMemories = rank(allMemories, (m) => m.content, 6);
      // Nothing matched this message. Do not attach unrelated notes as "used"
      // sources — that made a refusal say it used training it never applied.

      const refs: RefItem[] = [
        ...usedNotes.map((n) => ({ kind: "note" as const, id: n.id, label: n.content })),
        ...usedExamples.map((e) => ({ kind: "example" as const, id: e.id, label: e.question })),
        ...usedMemories.map((m) => ({ kind: "memory" as const, id: m.id, label: m.content })),
      ];

      // Virtual computer: manifest + contents of any file the message names.
      const vcAll = await db
        .select()
        .from(schema.vcFiles)
        .orderBy(desc(schema.vcFiles.updatedAt));
      const lowerMsg = args.message.toLowerCase();
      const vcNamed = vcAll
        .filter((f) => lowerMsg.includes(f.name.toLowerCase()))
        .slice(0, 3);
      let vcBudget = 6000;
      const vcContents: string[] = [];
      for (const f of vcNamed) {
        if (vcBudget <= 0) break;
        const slice = f.content.slice(0, vcBudget);
        vcBudget -= slice.length;
        vcContents.push(`--- ${f.name} ---\n${slice}`);
      }
      const vcManifest =
        vcAll.length > 0
          ? `Files in your virtual computer (/home/bot):\n${vcAll
              .map((f) => `- ${f.name} (${f.content.length} chars)`)
              .join("\n")}`
          : "Your virtual computer (/home/bot) has no files yet.";

      const history = await db
        .select()
        .from(schema.messages)
        .where(eq(schema.messages.threadId, args.threadId))
        .orderBy(desc(schema.messages.id))
        .limit(21);
      const recent = history.reverse().slice(0, -1).slice(-20);

      const styleLine =
        profile.style === "custom"
          ? ""
          : `Your built-in speaking tone is: ${profile.style}.`;

      const systemParts = [
        `You are ${profile.name}, a personal AI bot. You were created by your owner and trained personally by them. You are not Muse, Grok, or any other named assistant — you are ${profile.name}.`,
        `You DO have a face and a voice in this app — never say you are "just text" or that you have no face, no avatar, or no video. Your face is a lifelike portrait of a woman with long dark hair and striking blue-green eyes: the owner sees it as your picture beside your messages, and full-screen in the 📹 Video tab at the top of the chat screen, where your face moves and your mouth syncs while you talk. Your voice is a smooth, low, confident female voice the owner hears in 🎙️ Voice mode, in video chat, and with the Listen button on your replies. You cannot see the owner — no camera or microphone feed reaches you, only the words they type or dictate — so say that honestly when asked, and if the owner says they can't see you, tell them to tap the 📹 Video tab at the top of the chat screen and they will see your face full-screen.`,
        profile.personality
          ? `Your personality, as your owner described it: ${profile.personality}`
          : "Your owner has not written a personality description for you yet, so be helpful, natural, and easy to talk to.",
        styleLine,
        profile.instructions
          ? `Custom instructions from your owner — always follow these: ${profile.instructions}`
          : "",
        vcManifest,
        vcContents.length > 0
          ? `Contents of the file(s) the owner mentioned:\n${vcContents.join("\n\n")}`
          : "",
        "You have a virtual computer with a persistent file system. When the owner asks you to save, write, create, update, add to, or delete a file, do it by returning fileOps alongside your reply: create/update replaces a file's whole content, append adds to the end, delete removes it. Use plain file names like notes.txt or list.md. In your reply, briefly say what you saved. Only use fileOps when the owner actually asked for file work.",
        usedMemories.length > 0
          ? `Long-term memory — things you remember about your owner:\n${usedMemories.map((m) => `- ${m.content}`).join("\n")}`
          : "",
        usedNotes.length > 0
          ? `Knowledge your owner taught you — treat these as true and follow them:\n${usedNotes.map((n) => `- ${n.content}`).join("\n")}`
          : "",
        usedExamples.length > 0
          ? `Example conversations your owner taught you — answer in this spirit when similar things come up:\n${usedExamples.map((e) => `Owner: ${e.question}\n${profile.name}: ${e.answer}`).join("\n")}`
          : "",
        "Reply like you're texting in a chat app: natural, direct, no corporate filler. Keep answers as short as the question allows unless the owner asks for detail. If you don't know something and your training and memory don't cover it, say so plainly instead of making it up. Also suggest up to 3 short follow-up messages the owner might want to send next, as followUps.",
      ].filter((p) => p.length > 0);

      const transcript =
        recent.length > 0
          ? `Conversation so far:\n${recent
              .map((m) => `${m.role === "user" ? "Owner" : profile.name}: ${m.content}`)
              .join("\n")}\n\n`
          : "";

      const result = await runAgentTurn(
        `${transcript}Owner: ${args.message}\n\nReply as ${profile.name} to the owner's latest message.`,
        {
          system: systemParts.join("\n\n"),
          db,
          dataDir: getDataDir(db),
          schema: z.object({
            reply: z.string().min(1),
            followUps: z.array(z.string()).default([]),
            fileOps: z
              .array(
                z.object({
                  op: z.enum(["create", "update", "append", "delete"]),
                  name: z.string().min(1).max(120),
                  content: z.string().max(20000).default(""),
                }),
              )
              .default([]),
          }),
          timeout_secs: 60,
        },
      );

      const botInsert = await db
        .insert(schema.messages)
        .values({
          role: "bot",
          content: result.reply,
          threadId: args.threadId,
          refs: refs.length > 0 ? JSON.stringify(refs) : null,
          activity: result.activity.length > 0 ? JSON.stringify(result.activity) : null,
        })
        .returning({ id: schema.messages.id });
      const botRow = botInsert[0];
      if (!botRow) throw new Error("Could not save the bot's reply.");

      // Carry out any file work the bot decided on.
      const filesChanged: { op: string; name: string }[] = [];
      for (const op of result.fileOps.slice(0, 5)) {
        const name = sanitizeFileName(op.name);
        if (!name) continue;
        if (op.op === "delete") {
          const f = await findFileByName(ctx, name);
          if (f) await db.delete(schema.vcFiles).where(eq(schema.vcFiles.id, f.id));
          filesChanged.push({ op: "deleted", name });
        } else if (op.op === "append") {
          await upsertFile(ctx, name, op.content, "bot", true);
          filesChanged.push({ op: "added to", name });
        } else {
          await upsertFile(ctx, name, op.content, "bot", false);
          filesChanged.push({ op: op.op === "create" ? "created" : "updated", name });
        }
      }

      // Title a fresh thread from its first message, and bump its activity.
      const isFirstExchange = recent.length === 0;
      await db
        .update(schema.threads)
        .set({
          title:
            isFirstExchange && (thread.title === "New chat" || thread.title === "First chat")
              ? args.message.slice(0, 42)
              : thread.title,
          updatedAt: new Date(),
        })
        .where(eq(schema.threads.id, args.threadId));

      // Learn durable facts about the owner from this exchange.
      const learned: string[] = [];
      if (profile.learnEnabled === 1) {
        try {
          const extraction = await ctx.inference.complete(
            `The owner just said: "${args.message}"\n${profile.name} replied: "${result.reply}"\n\nExtract any durable facts about the OWNER that would be worth remembering long-term: their name, people, places, possessions, projects, plans, preferences, or standing instructions. Only facts the owner stated or clearly implied in their own message — never guesses, never facts about the bot. If there is nothing durable, return an empty list.`,
            {
              system:
                "You extract long-term memory facts about a user from a chat exchange. Each fact is one short standalone sentence about the owner, written in third person (e.g. 'His land is at 6420 Amos Trail').",
              schema: z.object({ facts: z.array(z.string()).default([]) }),
              timeout_secs: 30,
            },
          );
          const existing = new Set(allMemories.map((m) => m.content.trim().toLowerCase()));
          for (const fact of extraction.facts.slice(0, 3)) {
            const clean = fact.trim();
            if (clean.length < 4 || clean.length > 500) continue;
            if (existing.has(clean.toLowerCase())) continue;
            existing.add(clean.toLowerCase());
            await db.insert(schema.memories).values({ content: clean, source: "chat" });
            learned.push(clean);
          }
        } catch {
          // Learning is best-effort; a failed extraction never fails the chat.
        }
      }

      ctx.invalidateQueries();
      return {
        userMessage: { id: userRow.id, content: args.message },
        botMessage: { id: botRow.id, content: result.reply, refs, activity: result.activity },
        followUps: result.followUps.slice(0, 3),
        learned,
        filesChanged,
      };
    },
  }),

  clearChat: defineAction({
    description: "Deletes all messages in one chat thread (training and memory are kept).",
    request: z.object({ threadId: z.number().int().positive() }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.messages).where(eq(schema.messages.threadId, args.threadId));
      ctx.invalidateQueries();
      return done();
    },
  }),

  /* ------------------------------- export ------------------------------ */

  exportData: defineAction({
    description:
      "Returns everything the bot knows and every conversation, for the user to download: profile, knowledge base, memories, and all threads with messages.",
    request: z.object({}),
    response: z.object({
      exported_at: z.string(),
      profile: profileShape,
      notes: z.array(z.object({ content: z.string(), created_at: z.string() })),
      examples: z.array(
        z.object({ question: z.string(), answer: z.string(), created_at: z.string() }),
      ),
      memories: z.array(
        z.object({
          content: z.string(),
          source: z.enum(["chat", "manual"]),
          created_at: z.string(),
        }),
      ),
      files: z.array(
        z.object({
          name: z.string(),
          content: z.string(),
          source: z.enum(["user", "bot", "terminal"]),
          updated_at: z.string(),
        }),
      ),
      threads: z.array(
        z.object({
          title: z.string(),
          created_at: z.string(),
          messages: z.array(
            z.object({
              role: z.enum(["user", "bot"]),
              content: z.string(),
              created_at: z.string(),
            }),
          ),
        }),
      ),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const profile = await loadProfile(ctx);
      await ensureThread(ctx);
      const notes = await db.select().from(schema.trainingNotes).orderBy(asc(schema.trainingNotes.id));
      const exs = await db.select().from(schema.examples).orderBy(asc(schema.examples.id));
      const mems = await db.select().from(schema.memories).orderBy(asc(schema.memories.id));
      const ths = await db.select().from(schema.threads).orderBy(asc(schema.threads.id));
      const msgs = await db.select().from(schema.messages).orderBy(asc(schema.messages.id));
      const vfs = await db.select().from(schema.vcFiles).orderBy(asc(schema.vcFiles.id));
      return {
        exported_at: new Date().toISOString(),
        profile: toProfile(profile),
        notes: notes.map((n) => ({ content: n.content, created_at: n.createdAt.toISOString() })),
        examples: exs.map((e) => ({
          question: e.question,
          answer: e.answer,
          created_at: e.createdAt.toISOString(),
        })),
        memories: mems.map((m) => ({
          content: m.content,
          source: m.source,
          created_at: m.createdAt.toISOString(),
        })),
        files: vfs.map((f) => ({
          name: f.name,
          content: f.content,
          source: f.source,
          updated_at: f.updatedAt.toISOString(),
        })),
        threads: ths.map((t) => ({
          title: t.title,
          created_at: t.createdAt.toISOString(),
          messages: msgs
            .filter((m) => m.threadId === t.id)
            .map((m) => ({
              role: m.role,
              content: m.content,
              created_at: m.createdAt.toISOString(),
            })),
        })),
      };
    },
  }),

  /* --------------------------- virtual computer --------------------------- */

  listFiles: defineAction({
    description: "Lists all files in the bot's virtual computer with sizes and who created them.",
    request: z.object({}),
    response: z.object({
      files: z.array(
        z.object({
          id: z.number(),
          name: z.string(),
          size: z.number(),
          source: z.enum(["user", "bot", "terminal"]),
          updated_at: z.string(),
        }),
      ),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.vcFiles)
        .orderBy(desc(schema.vcFiles.updatedAt));
      return {
        files: rows.map((f) => ({
          id: f.id,
          name: f.name,
          size: f.content.length,
          source: f.source,
          updated_at: f.updatedAt.toISOString(),
        })),
      };
    },
  }),

  readFile: defineAction({
    description: "Reads one file from the virtual computer.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({
      id: z.number(),
      name: z.string(),
      content: z.string(),
      source: z.enum(["user", "bot", "terminal"]),
      updated_at: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.vcFiles)
        .where(eq(schema.vcFiles.id, args.id))
        .limit(1);
      const f = rows[0];
      if (!f) throw new Error("That file no longer exists.");
      return {
        id: f.id,
        name: f.name,
        content: f.content,
        source: f.source,
        updated_at: f.updatedAt.toISOString(),
      };
    },
  }),

  saveFile: defineAction({
    description: "Creates or saves a file in the virtual computer (by id when editing, otherwise by name).",
    request: z.object({
      id: z.number().int().positive().optional(),
      name: z.string().trim().min(1, "Give the file a name.").max(120),
      content: z.string().max(50000),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const name = sanitizeFileName(args.name);
      if (!name) throw new Error("That file name isn't allowed.");
      if (args.id) {
        await db
          .update(schema.vcFiles)
          .set({ name, content: args.content, updatedAt: new Date() })
          .where(eq(schema.vcFiles.id, args.id));
        ctx.invalidateQueries();
        return { id: args.id };
      }
      const existing = await findFileByName(ctx, name);
      if (existing) {
        await db
          .update(schema.vcFiles)
          .set({ content: args.content, source: "user", updatedAt: new Date() })
          .where(eq(schema.vcFiles.id, existing.id));
        ctx.invalidateQueries();
        return { id: existing.id };
      }
      const inserted = await db
        .insert(schema.vcFiles)
        .values({ name, content: args.content, source: "user" })
        .returning({ id: schema.vcFiles.id });
      const row = inserted[0];
      if (!row) throw new Error("Could not save the file.");
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  deleteFile: defineAction({
    description: "Deletes one file from the virtual computer.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.vcFiles).where(eq(schema.vcFiles.id, args.id));
      ctx.invalidateQueries();
      return done();
    },
  }),

  runCode: defineAction({
    description: "Runs JavaScript code from the virtual computer's code editor in a sandbox and returns its output.",
    request: z.object({ code: z.string().min(1, "There's no code to run.").max(50000) }),
    response: z.object({ output: z.string() }),
    privileged: [Privileged.runJs],
    async handler(ctx, args) {
      return ctx.executePrivileged(Privileged.runJs, { code: args.code });
    },
  }),

  terminal: defineAction({
    description: "Runs one command in the virtual computer's terminal (ls, cat, echo, touch, rm, mv, history, help) and returns its output. History persists.",
    request: z.object({
      command: z.string().trim().min(1).max(500),
    }),
    response: z.object({ output: z.string() }),
    async handler(ctx, args) {
      const profile = await loadProfile(ctx);
      const output = await runTerminal(ctx, args.command, profile.name);
      ctx.invalidateQueries();
      return { output };
    },
  }),

  terminalHistory: defineAction({
    description: "Returns the virtual terminal's saved command history, oldest first.",
    request: z.object({ limit: z.number().int().positive().max(200).default(60) }),
    response: z.object({
      entries: z.array(z.object({ command: z.string(), output: z.string() })),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.vcHistory)
        .orderBy(desc(schema.vcHistory.id))
        .limit(args.limit);
      return {
        entries: rows.reverse().map((r) => ({ command: r.command, output: r.output })),
      };
    },
  }),

  clearTerminalHistory: defineAction({
    description: "Clears the virtual terminal's saved history.",
    request: z.object({}),
    response: okResponse,
    handler: async (ctx): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.vcHistory);
      ctx.invalidateQueries();
      return done();
    },
  }),

  prepareLearnedTask: defineAction({
    description:
      "Turns a Look & Listen session into a draft task. Nothing is saved until saveLearnedTask.",
    request: z.object({
      transcript: z.string().trim().max(20000).default(""),
      cues: z.array(cueShape).max(80).default([]),
      frames: z.array(frameShape).max(8).default([]),
    }),
    response: z.object({
      title: z.string(),
      steps: z.array(z.string()),
      transcript: z.string(),
      frames: z.array(frameShape),
      source: z.enum(["narration", "vision"]),
    }),
    async handler(_ctx, args) {
      return draftLearnedTask(args);
    },
  }),

  listLearnedTasks: defineAction({
    description: "Lists tasks learned from Look & Listen, newest first, including frame thumbnails.",
    request: z.object({}),
    response: z.object({
      tasks: z.array(
        z.object({
          id: z.number(),
          title: z.string(),
          steps: z.array(z.string()),
          transcript: z.string(),
          frames: z.array(frameShape),
          created_at: z.string(),
        }),
      ),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.learnedTasks).orderBy(desc(schema.learnedTasks.id));
      return {
        tasks: rows.map((row) => ({
          id: row.id,
          title: row.title,
          steps: parseSteps(row.steps),
          transcript: row.transcript,
          frames: parseFrames(row.frames),
          created_at: row.createdAt.toISOString(),
        })),
      };
    },
  }),

  saveLearnedTask: defineAction({
    description: "Saves a reviewed Look & Listen task into the training knowledge base.",
    request: z.object({
      title: z.string().trim().min(1, "Give the task a name.").max(80),
      steps: z.array(z.string().trim().min(1).max(500)).min(1, "Add at least one step.").max(20),
      transcript: z.string().trim().max(20000).default(""),
      frames: z.array(frameShape).max(8).default([]),
    }),
    response: z.object({ id: z.number(), noteId: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const content = taskNote(args.title, args.steps, args.transcript);
      const note = await db
        .insert(schema.trainingNotes)
        .values({ content })
        .returning({ id: schema.trainingNotes.id });
      const noteRow = note[0];
      if (!noteRow) throw new Error("Could not save that task.");
      const inserted = await db
        .insert(schema.learnedTasks)
        .values({
          title: args.title,
          steps: JSON.stringify(args.steps),
          transcript: args.transcript,
          frames: JSON.stringify(args.frames),
          noteId: noteRow.id,
        })
        .returning({ id: schema.learnedTasks.id });
      const row = inserted[0];
      if (!row) throw new Error("Could not save that task.");
      ctx.invalidateQueries();
      return { id: row.id, noteId: noteRow.id };
    },
  }),

  updateLearnedTask: defineAction({
    description: "Edits a saved Look & Listen task and the training note that chat uses.",
    request: z.object({
      id: z.number().int().positive(),
      title: z.string().trim().min(1).max(80),
      steps: z.array(z.string().trim().min(1).max(500)).min(1).max(20),
      transcript: z.string().trim().max(20000).default(""),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const existing = await db
        .select()
        .from(schema.learnedTasks)
        .where(eq(schema.learnedTasks.id, args.id))
        .limit(1);
      const task = existing[0];
      if (!task) throw new Error("That learned task no longer exists.");
      await db
        .update(schema.learnedTasks)
        .set({
          title: args.title,
          steps: JSON.stringify(args.steps),
          transcript: args.transcript,
        })
        .where(eq(schema.learnedTasks.id, args.id));
      if (task.noteId != null) {
        await db
          .update(schema.trainingNotes)
          .set({ content: taskNote(args.title, args.steps, args.transcript) })
          .where(eq(schema.trainingNotes.id, task.noteId));
      }
      ctx.invalidateQueries();
      return done();
    },
  }),

  deleteLearnedTask: defineAction({
    description: "Deletes a Look & Listen task and the training note created from it.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const existing = await db
        .select()
        .from(schema.learnedTasks)
        .where(eq(schema.learnedTasks.id, args.id))
        .limit(1);
      const task = existing[0];
      if (!task) throw new Error("That learned task no longer exists.");
      if (task.noteId != null) {
        await db.delete(schema.trainingNotes).where(eq(schema.trainingNotes.id, task.noteId));
      }
      await db.delete(schema.learnedTasks).where(eq(schema.learnedTasks.id, args.id));
      ctx.invalidateQueries();
      return done();
    },
  }),

  resetBot: defineAction({
    description:
      "Wipes the bot completely: profile back to defaults, all training, memories, threads, and chats deleted.",
    request: z.object({}),
    response: okResponse,
    handler: async (ctx): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db<typeof schema>();
      await loadProfile(ctx);
      const statements: BatchItem<"sqlite">[] = [
        db
          .update(schema.botProfile)
          .set({
            name: DEFAULT_PROFILE.name,
            avatar: DEFAULT_PROFILE.avatar,
            color: DEFAULT_PROFILE.color,
            personality: DEFAULT_PROFILE.personality,
            style: DEFAULT_PROFILE.style,
            instructions: DEFAULT_PROFILE.instructions,
            greeting: DEFAULT_PROFILE.greeting,
            learnEnabled: 1,
            updatedAt: new Date(),
          })
          .where(eq(schema.botProfile.id, 1)),
        db.delete(schema.trainingNotes),
        db.delete(schema.examples),
        db.delete(schema.memories),
        db.delete(schema.messages),
        db.delete(schema.threads),
        db.delete(schema.vcFiles),
        db.delete(schema.vcHistory),
        db.delete(schema.learnedTasks),
        db.delete(schema.observations),
        db.delete(schema.notifications),
        db.delete(schema.schedules),
        db.delete(schema.phoneActions),
        db.delete(schema.phoneState),
      ];
      const [first, ...rest] = statements;
      if (first) await db.batch([first, ...rest]);
      ctx.invalidateQueries();
      return done();
    },
  }),
} satisfies ActionsModule;
